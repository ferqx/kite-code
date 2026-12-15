import { ArrowDown01Icon, BrowserIcon, TerminalIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useConversationReadActive } from '../conversation-activity';
import { BrowserTaskPreview } from './BrowserTaskPreview';
import { browserControlIcon } from './browser-control-icon';
import { type BrowserTaskRoute, browserTaskGroups } from './browser-task-groups';
import { browserTaskRecords } from './browser-task-records';
import { NativeButton } from './components/ui/button';
import type { SessionBrowserTabInfo, SessionTabsModel } from './SessionTabs';
import { completedBrowserTool, usedBrowserLabel } from './tool-activity-labels';
import type { Message } from './types';

type TaskPage = Omit<NonNullable<SessionBrowserTabInfo['task']>, 'turnId'> & {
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
) {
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
      title: '网页记录',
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
  }, [tabs, enabled, records, missingPage, messages, scope, selected]);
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

const browserName = '内置浏览器';
const statusLabels = {
  running: '进行中',
  handoff: '等待用户操作',
  ended: '已结束',
  completed: '已完成',
  stopped: '已停止',
  failed: '未完成',
  partial: '部分失败',
  unknown: '待确认',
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
  if (item.browserWaitExpired) return '等待到期，网页尚未出现目标文字';
  if (item.toolName === 'shell_execute') return '已运行命令';
  if (completedBrowserTool(item)) {
    const action = item.target || (item.title !== '浏览器操作' && item.title);
    return action ? `使用了浏览器 · ${action}` : '使用了浏览器';
  }
  switch (item.status) {
    case 'failed':
      return '浏览器操作失败';
    case 'rejected':
      return '已拒绝';
    case 'cancelled':
    case 'interrupted':
      return '已停止';
    case 'not_executed':
      return '未执行';
    case 'running':
      return item.title || '正在使用浏览器';
    case 'queued':
      return '等待执行';
    default:
      return '待确认';
  }
}

export function BrowserTaskCard({
  turnId,
  messages,
  outcome,
  cancelling,
  ended,
}: {
  turnId: string;
  messages: readonly Message[];
  outcome?: Message['turnTerminalStatus'];
  cancelling?: boolean;
  ended?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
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
  useLayoutEffect(() => {
    confirmed.current = status
      ? { identity, status, archived, operating, purpose, receipt }
      : undefined;
  }, [identity, status, archived, operating, purpose, receipt]);
  if (!page) return null;
  const settled = !!status && status !== 'running' && status !== 'handoff';
  const result = status === 'completed' && !archived;
  const compact = settled && !result;
  const inPanel = !settled && !archived && page.inPanel;
  const waitDescription = /^(?:正在|继续)?等待|^(?:waiting|wait)\b/iu;
  const title =
    messages.find(
      (item) => completedBrowserTool(item) && item.target && !waitDescription.test(item.target),
    )?.target ?? (status === 'running' ? '正在使用浏览器' : usedBrowserLabel);
  const live = status === 'running' && page.controlled && page.control === 'active';
  const closed = archived === 'closed';
  const waiting =
    status === 'running' &&
    ((live && page.waitingForText) ||
      (last?.status === 'running' &&
        last.title === '等待网页状态' &&
        last.dispatchCommitted !== false));
  const pageTitle = archived ? saved?.title : page.title;
  const caption = waiting
    ? (page.waitingForText && last?.target) || '等待网页状态'
    : settled && purpose && waitDescription.test(purpose)
      ? pageTitle || usedBrowserLabel
      : purpose || pageTitle;
  const statusText = status
    ? statusLabels[status]
    : archived === 'unavailable'
      ? '暂不可用'
      : undefined;
  const label = archived
    ? closed
      ? '网页已关闭'
      : '网页记录'
    : page.background
      ? '恢复后台网页'
      : '在内置浏览器中查看';
  return (
    <div
      className="browser-task"
      data-result={result || undefined}
      data-compact={compact || undefined}
    >
      <NativeButton
        type="button"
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
        <span className="browser-task-details">
          <span className="browser-task-bar">
            <span className="browser-task-surface">
              <HugeiconsIcon icon={browserControlIcon} size={20} aria-hidden="true" />
              {browserName}
            </span>
          </span>
          <span className="browser-task-caption">{caption && <bdi>{caption}</bdi>}</span>
          <span className="browser-task-status" aria-live="polite">
            {operating && !waiting ? 'Agent 正在操作' : statusText}
          </span>
        </span>
        <span className="browser-task-screen">
          {inPanel && (
            <span className="browser-panel-notice">
              <HugeiconsIcon icon={BrowserIcon} size={22} aria-hidden="true" />
              浏览器已在侧边面板中打开
            </span>
          )}
          <BrowserTaskPreview
            key={identity}
            readFrame={page.readFrame}
            active={active && !!page.open && !inPanel && !compact}
            live={live}
            archived={!!archived}
            released={page.control === 'released'}
          />
        </span>
      </NativeButton>
      <NativeButton
        type="button"
        className="browser-task-heading"
        aria-expanded={expanded}
        disabled={!messages.length}
        onClick={() => setExpanded(!expanded)}
      >
        <HugeiconsIcon icon={browserControlIcon} className="browser-task-icon" aria-hidden="true" />
        <bdi>{title}</bdi>
        {!!messages.length && <HugeiconsIcon icon={ArrowDown01Icon} size={14} aria-hidden="true" />}
      </NativeButton>
      {expanded && (
        <ol className="browser-task-steps">
          {messages.map((item) => (
            <li key={item.presentationKey ?? item.id}>
              <HugeiconsIcon
                icon={item.toolName === 'shell_execute' ? TerminalIcon : browserControlIcon}
                size={14}
                aria-hidden="true"
              />
              <bdi>{stepLabel(item)}</bdi>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
