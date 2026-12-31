import { ArrowDown01Icon, BrowserIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useConversationReadActive } from '../conversation-activity';
import { BrowserTaskPreview } from './BrowserTaskPreview';
import { type BrowserTaskRoute, browserTaskGroups } from './browser-task-groups';
import { browserTaskRecords } from './browser-task-records';
import { NativeButton } from './components/ui/button';
import { TraceCollapsible, TraceIcon } from './components/ui/trace';
import { DeferredProcessContent } from './DeferredProcessContent';
import { displayText, useTranslation } from './i18n';
import type { SessionBrowserTabInfo, SessionTabsModel } from './SessionTabs';
import { ToolGlyphIcon, ToolMessageIcon } from './ToolMessageIcon';
import {
  browserActivityLabel,
  browserResultUnconfirmed,
  completedBrowserTool,
  toolTarget,
  usedBrowserLabel,
} from './tool-activity-labels';
import type { Message } from './types';
import { useBrowserResultMotion } from './use-browser-result-motion';

type BrowserResultReader = NonNullable<
  import('./session-page/shared').SessionPageProps['browserResult']
>;
type TaskPage = Omit<NonNullable<SessionBrowserTabInfo['task']>, 'turnId'> & {
  browserResult?: BrowserResultReader;
  title: string;
  route?: BrowserTaskRoute;
  controlled: boolean;
  open?: (relatedPages?: readonly string[]) => void;
  relatedPages?: readonly string[];
  remember?: (id: string) => void;
  archived?: 'checking' | 'unavailable' | 'closed';
  background?: boolean;
  inPanel?: boolean;
};

export const BrowserTasksContext = createContext<ReadonlyMap<string, TaskPage>>(new Map());

/** A turn can visit several tabs. Only an existing, host-bound page can be revealed. */
export function useBrowserTasks(
  model: SessionTabsModel,
  enabled: boolean,
  reveal: () => void,
  scope: string | undefined,
  messages: readonly Message[],
  presented: boolean,
  browserResult?: BrowserResultReader,
) {
  const uiText = useTranslation('activity');

  const current = useRef({ model, enabled, reveal });
  current.current = { model, enabled, reveal };
  const tabs = model.mountedTabs ?? model.tabs;
  const records = useMemo(() => browserTaskRecords(scope), [scope]);
  const missingPage = model.restoreIssue ? 'unavailable' : model.restoring ? 'checking' : 'closed';
  const displayed = useRef<{ scope?: string; sequences: Map<string, number> } | undefined>(
    undefined,
  );
  const selected = presented ? model.active : undefined;
  const tasks = useMemo(() => {
    const pages = new Map<string, TaskPage>();
    const siblings = new Map<string, TaskPage[]>();
    const missing = (): TaskPage => ({
      browserResult,
      title: uiText('pageHistory'),
      sequence: 0,
      control: 'released',
      controlled: false,
      archived: missingPage,
    });
    for (const tab of tabs) {
      if (tab.kind !== 'browser' || !tab.browser?.task) continue;
      const { turnId, ...task } = tab.browser.task;
      const open = (relatedPages?: readonly string[]) => {
        const latest = current.current;
        if (!latest.enabled || (latest.model.mountedTabs ?? latest.model.tabs) !== tabs) return;
        if (latest.model.revealTask) {
          if (!latest.model.revealTask(tab.id, turnId, task.sequence, relatedPages)) return;
        } else latest.model.select(tab.id);
        latest.reveal();
      };
      const source: TaskPage = {
        ...task,
        browserResult,
        controlled: tab.browser.controlled,
        title: tab.title,
        background: tab.background,
        inPanel: !tab.background && selected === tab.id,
        remember: () => records.remember(turnId),
        open: enabled ? open : undefined,
      };
      const list = siblings.get(turnId) ?? [];
      list.push(source);
      siblings.set(turnId, list);
      if ((pages.get(turnId)?.sequence ?? 0) < task.sequence) pages.set(turnId, source);
    }
    // A renderer can start with a new storage origin. Verified saved steps
    // restore the card even if this window never displayed its live page.
    const turns = new Set(records.turns);
    for (const message of messages) {
      if (
        message.browserPageReceipt &&
        message.turnId &&
        message.role === 'tool' &&
        message.toolName === 'browser_execute' &&
        !message.presentationOwner
      )
        turns.add(message.turnId);
    }
    for (const turnId of turns) {
      if (pages.has(turnId)) continue;
      pages.set(turnId, missing());
    }
    for (const list of siblings.values()) list.sort((a, b) => b.sequence - a.sequence);
    return browserTaskGroups(
      messages,
      pages,
      siblings,
      missing,
      displayed.current?.scope === scope ? displayed.current?.sequences : undefined,
    );
  }, [uiText, tabs, enabled, records, missingPage, messages, scope, selected, browserResult]);
  useLayoutEffect(() => {
    // Retain only the displayed binding sequence across the short interval
    // between native release and the persisted tool receipt.
    displayed.current = {
      scope,
      sequences: new Map([...tasks].map(([key, page]) => [key, page.sequence])),
    };
  }, [scope, tasks]);
  return tasks;
}

const browserName = () => displayText('activity', 'builtInBrowser');
const statusLabels = {
  get running() {
    return displayText('activity', 'inProgress');
  },
  get handoff() {
    return displayText('activity', 'waitingForUser');
  },
  get ended() {
    return displayText('activity', 'ended');
  },
  get completed() {
    return displayText('activity', 'completed');
  },
  get stopped() {
    return displayText('activity', 'stopped');
  },
  get failed() {
    return displayText('activity', 'incomplete');
  },
  get partial() {
    return displayText('activity', 'partiallyFailed');
  },
  get unknown() {
    return displayText('activity', 'outcomeUnknown');
  },
};

function browserTaskStatus(
  control: TaskPage['control'],
  last: Message | undefined,
  phase: NonNullable<Message['browserTask']>['phase'] | undefined,
  outcome: Message['turnTerminalStatus'],
  issue: 'failed' | 'unknown' | undefined,
  ended: boolean,
): keyof typeof statusLabels {
  if (control === 'unknown' || issue === 'unknown') return 'unknown';
  if (phase) {
    // A release is a durable fact about this browser operation. A handoff
    // can ask for attention only while its owning turn is still live.
    if (phase === 'ended') return issue ? 'partial' : 'ended';
    if (phase === 'finish') return issue ? 'partial' : 'completed';
    if (phase === 'handoff') {
      if (!outcome && !ended) return 'handoff';
      if (last?.status === 'failed') return 'failed';
      return issue ? 'partial' : 'ended';
    }
    // Run cleanup can release a page after an intermediate observation.
    // Only an explicit finish can establish browser task success.
    if (outcome === 'cancelled' || outcome === 'aborted') return 'stopped';
    if (outcome === 'failed') return 'failed';
    if (outcome || ended) return issue ? 'partial' : 'ended';
    return 'running';
  }
  // The live row is also marked unconfirmed while its saved receipt takes over.
  // Neither that transition nor a single successful action ends browser control.
  if ((control === 'active' || control === 'paused') && !(last?.browserTask && (outcome || ended)))
    return 'running';
  // The turn can stop before the browser receipt replaces either the live
  // action or its saved placeholder. A saved row alone has no tool outcome.
  if (
    last?.status === 'running' ||
    (last?.executionUnconfirmed && (!last.settled || last.status === undefined))
  )
    return 'running';
  if (
    outcome === 'cancelled' ||
    outcome === 'aborted' ||
    last?.status === 'cancelled' ||
    last?.status === 'interrupted'
  )
    return 'stopped';
  if (last?.browserWaitExpired) return issue ? 'partial' : 'ended';
  // A later successful observation does not prove that an earlier action
  // succeeded. Each card summarizes only the receipts for its own task.
  if (last ? completedBrowserTool(last) : outcome === 'completed')
    return issue === 'failed' ? 'partial' : 'completed';
  if (
    last?.status === 'failed' ||
    last?.status === 'rejected' ||
    last?.status === 'not_executed' ||
    outcome === 'failed'
  )
    return 'failed';
  return 'running';
}

function stepLabel(item: Message) {
  if (browserResultUnconfirmed(item)) return displayText('activity', 'outcomeUnknown');
  if (item.toolName === 'shell_execute') return displayText('activity', 'ranCommand');
  if (!item.browserWaitExpired && (completedBrowserTool(item) || item.status === 'running'))
    return browserActivityLabel(item);
  const status = stepStatus(item);
  return toolTarget(item)
    ? `${browserActivityLabel(item)} · ${status}`
    : `${displayText('activity', 'browserAction')} · ${status}`;
}

function stepStatus(item: Message) {
  if (item.browserWaitExpired) return displayText('activity', 'timedOutWaitingForTextOnThe');
  switch (item.status) {
    case 'failed':
      return displayText('activity', 'browserActionFailed');
    case 'rejected':
      return displayText('activity', 'denied');
    case 'cancelled':
    case 'interrupted':
      return displayText('activity', 'stopped');
    case 'not_executed':
      return displayText('activity', 'notRun');
    case 'queued':
      return displayText('activity', 'waitingToRun');
    case 'unknown':
    case 'recovery_required':
      return displayText('activity', 'outcomeUnknown');
    default:
      return displayText('activity', 'awaitingConfirmation');
  }
}

export function BrowserTaskCard({
  turnId,
  messages,
  traceContent,
  onTraceOpen,
  outcome,
  cancelling,
  ended,
}: {
  turnId: string;
  messages: readonly Message[];
  traceContent?: ReactNode;
  onTraceOpen?: (open: boolean) => void;
  outcome?: Message['turnTerminalStatus'];
  cancelling?: boolean;
  ended?: boolean;
}) {
  const uiText = useTranslation('activity');

  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const hadTrace = useRef(false);
  useLayoutEffect(() => {
    const hasTrace = traceContent !== undefined;
    if (hasTrace && !hadTrace.current && expanded) onTraceOpen?.(true);
    hadTrace.current = hasTrace;
  }, [traceContent, expanded, onTraceOpen]);
  const page = useContext(BrowserTasksContext).get(turnId);
  const active = useConversationReadActive();
  const lastPage = useRef<{ turnId: string; identity: string; title: string } | undefined>(
    undefined,
  );
  const saved =
    page?.archived && lastPage.current?.turnId === turnId ? lastPage.current : undefined;
  const identity = saved?.identity ?? JSON.stringify([turnId, page?.sequence, page?.pageToken]);
  useLayoutEffect(() => {
    if (!page || page.archived) return;
    page.remember?.(turnId);
    lastPage.current = { turnId, identity, title: page.title };
  }, [identity, page, turnId]);
  const confirmed = useRef<
    | {
        identity: string;
        status: keyof typeof statusLabels;
        archived?: TaskPage['archived'];
        operating: boolean;
        purpose?: string;
        waitedTarget?: string;
        receipt?: Message['browserTask'];
      }
    | undefined
  >(undefined);
  let last: Message | undefined;
  let purpose: string | undefined;
  let hasScriptReceipt = false;
  let issue: 'failed' | 'unknown' | undefined;
  for (const item of messages) {
    if (item.toolName !== 'browser_execute') continue;
    last = item;
    hasScriptReceipt ||= !!item.browserTask;
    if (item.status === 'unknown' || item.status === 'recovery_required') issue = 'unknown';
    else if (item.status === 'failed') issue ??= 'failed';
    if (completedBrowserTool(item)) purpose = item.target;
  }
  // During selection restore the same released page can temporarily lose its
  // receipt. Do not restart a finished task while waiting for that receipt.
  const previous = confirmed.current?.identity === identity ? confirmed.current : undefined;
  const checking = page?.archived === 'checking';
  const archived = checking && previous?.archived ? previous.archived : page?.archived;
  // Rechecking the same settled row must not turn a prior release into
  // a new wait. Never borrow a receipt across tasks or page bindings.
  const receipt =
    last?.browserTask &&
    (completedBrowserTool(last) ||
      (last.status === 'failed' &&
        last.settled &&
        !last.executionUnconfirmed &&
        last.browserTask.phase !== 'active') ||
      (last.executionUnconfirmed &&
        last.settled &&
        last.status === 'completed' &&
        previous?.receipt?.id === last.browserTask.id &&
        previous.receipt.phase === last.browserTask.phase))
      ? last.browserTask
      : undefined;
  // A settled empty tab list also applies when returning to a session
  // whose original card (and its local page reference) has unmounted.
  const noHandoffPage = receipt?.phase === 'handoff' && archived === 'closed';
  const next =
    page &&
    browserTaskStatus(page.control, last, receipt?.phase, outcome, issue, !!ended || noHandoffPage);
  const restoring =
    page?.control === 'released' &&
    next === 'running' &&
    (!page.open ||
      !last ||
      last.executionUnconfirmed ||
      // A new call can simply list tabs. Keep the released card settled
      // until there is actual control or a new receipt for this page.
      (hasScriptReceipt && !last.settled && previous && previous.status !== 'running'));
  // On a cold restore the last successful click can arrive before the live
  // tab list. It cannot establish that the browser task has finished.
  // An explicit host release settles this task even while the tab list is
  // refreshing. Keeping an old live label here would show two running cards.
  const released = receipt && receipt.phase !== 'active';
  // While restoring, only a known retained page can request manual action.
  const checkHandoff = next === 'handoff' && (!saved || previous?.status === 'ended');
  const awaitingPage =
    (!released || checkHandoff) &&
    !ended &&
    !(last?.browserTask && outcome) &&
    next !== 'unknown' &&
    (checking || (archived === 'unavailable' && !outcome));
  // A successful observation is still the latest receipt if cancellation
  // releases a held tab between model calls. Wait for the turn's stop result.
  const stopping =
    cancelling && !outcome && next === 'completed' && last?.browserTask?.phase !== 'finish';
  const status =
    awaitingPage || (restoring && previous)
      ? previous?.status
      : stopping
        ? (previous?.status ?? 'running')
        : next;
  // Rechecking the tab list can disable the button during a handoff. Keep
  // the last label for this page until the new page actually takes control.
  const operating =
    status === 'running' &&
    (page?.control === 'active' ||
      ((checking || (restoring === true && !outcome)) && previous?.operating === true));
  if (
    hasScriptReceipt &&
    last?.status === 'running' &&
    last.target &&
    last.dispatchCommitted !== false &&
    (operating || last.target === previous?.purpose)
  )
    purpose = last.target;
  else if (previous?.purpose && (!last || last.executionUnconfirmed)) purpose = previous.purpose;
  // A wait following a confirmed action is part of the same operation.
  const waitedTarget = last?.browserActionReceipt
    ? undefined
    : page?.waitingForText
      ? last?.target
      : previous?.waitedTarget;
  useLayoutEffect(() => {
    confirmed.current = status
      ? { identity, status, archived, operating, purpose, receipt, waitedTarget }
      : undefined;
  }, [identity, status, archived, operating, purpose, receipt, waitedTarget]);
  const resultKey = status === 'completed' ? last?.presentationKey : undefined;
  const archive = page?.browserResult;
  const token = page?.pageToken;
  const sequence = page?.sequence;
  const releasedPage = page?.control === 'released' && !archived;
  useEffect(() => {
    if (resultKey && archive && releasedPage && token && sequence)
      void archive(resultKey, { pageToken: token, sequence }).catch(() => {});
  }, [resultKey, archive, releasedPage, token, sequence]);
  const restoreKey = archived && !saved && last?.browserPageReceipt ? resultKey : undefined;
  const [restored, setRestored] = useState<{ key: string; title: string }>();
  const restoreFrame = useMemo(() => {
    if (!restoreKey || !archive) return;
    return async () => {
      const result = await archive(restoreKey);
      if (!result) return null;
      setRestored({ key: restoreKey, title: result.title });
      return { jpeg: result.jpeg };
    };
  }, [restoreKey, archive]);
  const settled = !!status && status !== 'running' && status !== 'handoff';
  const result = status === 'completed' && (!archived || !!saved || !!last?.browserPageReceipt);
  const cardRef = useBrowserResultMotion(
    active && !!page && !archived && (status === 'running' || status === 'handoff'),
    active && result && !archived,
  );
  if (!page) return null;
  const compact = settled && !result;
  const inPanel = !settled && !archived && page.inPanel;
  const title =
    messages.find(
      (item) =>
        (completedBrowserTool(item) ||
          (item.toolName === 'browser_execute' && item.status === 'running')) &&
        item.target &&
        item.browserOperation !== 'wait' &&
        item.target !== waitedTarget,
    )?.target ??
    (status === 'stopped' && last?.target
      ? last.target
      : status
        ? statusLabels[status]
        : uiText('usingBrowser'));
  const live = status === 'running' && page.controlled && page.control === 'active';
  const closed = archived === 'closed';
  const waiting =
    status === 'running' &&
    ((live && page.waitingForText) ||
      (last?.status === 'running' &&
        last.browserOperation === 'wait' &&
        last.dispatchCommitted !== false));
  const pageTitle = archived
    ? (saved?.title ?? (restored?.key === restoreKey ? restored?.title : undefined))
    : page.title;
  const caption = waiting
    ? (page.waitingForText && last?.target) || uiText('waitingForPageState')
    : settled && purpose && (last?.browserOperation === 'wait' || purpose === waitedTarget)
      ? pageTitle || usedBrowserLabel()
      : purpose || pageTitle || (result ? title : undefined);
  const statusText =
    status === 'unknown' && messages.some(browserResultUnconfirmed)
      ? uiText('outcomeUnknown')
      : status
        ? statusLabels[status]
        : archived === 'unavailable'
          ? uiText('unavailable')
          : undefined;
  const label = archived
    ? closed
      ? uiText('pageClosed')
      : uiText('pageHistory')
    : page.background
      ? uiText('restoreBackgroundPage')
      : uiText('viewInBuiltInBrowser');
  const browserIcon = (
    <ToolGlyphIcon kind="browser" className="browser-task-icon" moving={active && live} />
  );
  return (
    <TraceCollapsible
      open={expanded}
      onOpenChange={setExpanded}
      className="browser-task"
      data-result={result || undefined}
      data-compact={compact || undefined}
      data-browser-trace={traceContent !== undefined || undefined}
    >
      <NativeButton
        type="button"
        ref={cardRef}
        hidden={compact && traceContent !== undefined}
        className="browser-task-card"
        data-state={status}
        data-live={live || undefined}
        data-background={page.background || undefined}
        data-archived={archived}
        aria-label={caption ? `${label} ${caption}` : label}
        aria-description={statusText}
        aria-controls={archived ? undefined : 'session-tabs'}
        title={archived ? label : page.title}
        disabled={!page.open || !active}
        onClick={() => page.open?.(page.relatedPages)}
      >
        {compact && browserIcon}
        <span className="browser-task-details">
          <span className="browser-task-bar">
            <span className="browser-task-surface">
              <ToolGlyphIcon kind="browser" moving={active && live} size={20} />
              {browserName()}
            </span>
          </span>
          <span className="browser-task-caption">{caption && <bdi>{caption}</bdi>}</span>
          <span className="browser-task-status" aria-live="polite">
            {operating && !waiting ? uiText('agentInControl') : statusText}
          </span>
        </span>
        <span className="browser-task-screen">
          {inPanel && (
            <span className="browser-panel-notice">
              <HugeiconsIcon icon={BrowserIcon} size={22} aria-hidden="true" />
              {uiText('browserOpenInSidePanel')}
            </span>
          )}
          <BrowserTaskPreview
            key={restoreKey ?? identity}
            readFrame={restoreFrame ?? page.readFrame}
            active={active && (!!page.open || !!restoreFrame) && !inPanel && !compact}
            live={live}
            archived={!!archived}
            released={page.control === 'released'}
          />
        </span>
      </NativeButton>
      {traceContent ?? (
        <>
          <NativeButton
            type="button"
            className="browser-task-heading"
            aria-controls={panelId}
            aria-expanded={expanded}
            disabled={!messages.length}
            onClick={() => setExpanded(!expanded)}
          >
            {!compact && browserIcon}
            <bdi>
              {displayText('activity', 'browserAction')} ·{' '}
              {status === 'unknown' ? statusLabels.unknown : title}
            </bdi>
            {!!messages.length && (
              <TraceIcon className="conversation-trace-chevron">
                <HugeiconsIcon icon={ArrowDown01Icon} />
              </TraceIcon>
            )}
          </NativeButton>
          <DeferredProcessContent
            trace
            id={panelId}
            className="browser-task-panel"
            open={expanded}
            render={() => (
              <ol className="browser-task-steps">
                {messages.map((item) => (
                  <li key={item.presentationKey ?? item.id}>
                    <ToolMessageIcon message={item} />
                    <bdi>{stepLabel(item)}</bdi>
                  </li>
                ))}
              </ol>
            )}
          />
        </>
      )}
    </TraceCollapsible>
  );
}
