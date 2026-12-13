import { ArrowExpand01Icon, BrowserIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { createContext, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import { useConversationReadActive } from '../conversation-activity';
import { BrowserTaskPreview } from './BrowserTaskPreview';
import { browserControlIcon } from './browser-control-icon';
import { browserTaskRecords } from './browser-task-records';
import { NativeButton } from './components/ui/button';
import type { SessionBrowserTabInfo, SessionTabsModel } from './SessionTabs';
import { SiteMark } from './SiteMark';
import { completedBrowserTool, usedBrowserLabel } from './tool-activity-labels';
import type { Message } from './types';

type TaskPage = Omit<NonNullable<SessionBrowserTabInfo['task']>, 'turnId'> & {
  title: string;
  controlled: boolean;
  siteIconPixels?: string;
  open?: () => void;
  remember?: (id: string) => void;
  archived?: 'checking' | 'unavailable' | 'closed';
  background?: boolean;
};

export const BrowserTasksContext = createContext<ReadonlyMap<string, TaskPage>>(new Map());

/** A turn can visit several tabs. Only an existing, host-bound page can be revealed. */
export function useBrowserTasks(
  model: SessionTabsModel,
  enabled: boolean,
  reveal: () => void,
  scope: string | undefined,
  messages: readonly Message[],
) {
  const current = useRef({ model, enabled, reveal });
  current.current = { model, enabled, reveal };
  const tabs = model.mountedTabs ?? model.tabs;
  const records = useMemo(() => browserTaskRecords(scope), [scope]);
  const missingPage = model.restoreIssue ? 'unavailable' : model.restoring ? 'checking' : 'closed';
  return useMemo(() => {
    const pages = new Map<string, TaskPage>();
    for (const tab of tabs) {
      if (tab.kind !== 'browser' || !tab.browser?.task) continue;
      const { turnId, ...task } = tab.browser.task;
      if ((pages.get(turnId)?.sequence ?? 0) >= task.sequence) continue;
      const open = () => {
        const latest = current.current;
        if (!latest.enabled || (latest.model.mountedTabs ?? latest.model.tabs) !== tabs) return;
        if (latest.model.revealTask) {
          if (!latest.model.revealTask(tab.id, turnId, task.sequence)) return;
        } else latest.model.select(tab.id);
        latest.reveal();
      };
      pages.set(turnId, {
        ...task,
        controlled: tab.browser.controlled,
        title: tab.title,
        siteIconPixels: tab.browser.siteIconPixels,
        background: tab.background,
        remember: records.remember,
        open: enabled ? open : undefined,
      });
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
      pages.set(turnId, {
        title: '网页记录',
        sequence: 0,
        control: 'released',
        controlled: false,
        archived: missingPage,
      });
    }
    return pages;
  }, [tabs, enabled, records, missingPage, messages]);
}

const browserName = '内置浏览器';
const statusLabels = {
  running: '进行中',
  completed: '已完成',
  stopped: '已停止',
  failed: '未完成',
  partial: '部分失败',
  unknown: '待确认',
};

function browserTaskStatus(
  control: TaskPage['control'],
  last: Message | undefined,
  outcome: Message['turnTerminalStatus'],
  issue: 'failed' | 'unknown' | undefined,
): keyof typeof statusLabels {
  if (control === 'unknown' || issue === 'unknown') return 'unknown';
  // The live row is also marked unconfirmed while its saved receipt takes over.
  // Neither that transition nor a single successful action ends browser control.
  if (control === 'active' || control === 'paused') return 'running';
  if (
    outcome === 'cancelled' ||
    outcome === 'aborted' ||
    last?.status === 'cancelled' ||
    last?.status === 'interrupted'
  )
    return 'stopped';
  // A later successful observation does not prove that an earlier action
  // succeeded. The card summarizes all browser receipts in this turn.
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

export function BrowserTaskCard({
  turnId,
  messages,
  outcome,
}: {
  turnId: string;
  messages: readonly Message[];
  outcome?: Message['turnTerminalStatus'];
}) {
  const page = useContext(BrowserTasksContext).get(turnId);
  const active = useConversationReadActive();
  const lastPage = useRef<
    | {
        turnId: string;
        identity: string;
        title: string;
        site?: string;
        siteIconPixels?: string;
      }
    | undefined
  >(undefined);
  const saved =
    page?.archived && lastPage.current?.turnId === turnId ? lastPage.current : undefined;
  const identity = saved?.identity ?? JSON.stringify([turnId, page?.sequence, page?.pageToken]);
  useLayoutEffect(() => {
    if (!page || page.archived) return;
    page.remember?.(turnId);
    const { title, site, siteIconPixels } = page;
    lastPage.current = { turnId, identity, title, site, siteIconPixels };
  }, [identity, page, turnId]);
  const confirmed = useRef<
    | {
        identity: string;
        status: keyof typeof statusLabels;
        archived?: TaskPage['archived'];
        operating: boolean;
        purpose?: string;
      }
    | undefined
  >(undefined);
  let last: Message | undefined;
  let purpose: string | undefined;
  let issue: 'failed' | 'unknown' | undefined;
  for (const item of messages) {
    if (item.toolName !== 'browser_execute') continue;
    last = item;
    if (item.status === 'unknown' || item.status === 'recovery_required') issue = 'unknown';
    else if (item.status === 'failed') issue ??= 'failed';
    if (completedBrowserTool(item) && item.target) purpose = item.target;
  }
  // During selection restore the same released page can temporarily lose its
  // receipt. Do not restart a finished task while waiting for that receipt.
  const previous = confirmed.current?.identity === identity ? confirmed.current : undefined;
  const next = page && browserTaskStatus(page.control, last, outcome, issue);
  const restoring =
    page?.control === 'released' &&
    next === 'running' &&
    (!page.open || !last || last.executionUnconfirmed);
  // On a cold restore the last successful click can arrive before the live
  // tab list. It cannot establish that the browser task has finished.
  const checking = page?.archived === 'checking';
  const archived = checking && previous?.archived ? previous.archived : page?.archived;
  const awaitingPage = checking || (archived === 'unavailable' && !outcome);
  const status = awaitingPage || (restoring && previous) ? previous?.status : next;
  // Rechecking the tab list can disable the button during a handoff. Keep
  // the last label for this page until the new page actually takes control.
  const operating =
    status === 'running' &&
    (page?.control === 'active' ||
      ((checking || restoring === true) && previous?.operating === true));
  if (previous?.purpose && (!last || last.executionUnconfirmed)) purpose = previous.purpose;
  useLayoutEffect(() => {
    confirmed.current = status ? { identity, status, archived, operating, purpose } : undefined;
  }, [identity, status, archived, operating, purpose]);
  if (!page) return null;
  const live = page.controlled && page.control === 'active';
  const display = saved ?? page;
  const recordOnly = archived && !saved;
  const closed = archived === 'closed';
  const caption = purpose || (recordOnly ? (closed ? '未保留网页预览' : '') : display.title);
  const label = archived
    ? closed
      ? '网页已关闭'
      : '网页记录'
    : page.background
      ? '恢复后台网页'
      : '在内置浏览器中查看';
  return (
    <div className="browser-task">
      <div className="browser-task-heading">
        <HugeiconsIcon icon={browserControlIcon} className="browser-task-icon" aria-hidden="true" />
        {usedBrowserLabel}
      </div>
      <NativeButton
        type="button"
        className="browser-task-card"
        data-state={status}
        data-live={live || undefined}
        data-background={page.background || undefined}
        data-archived={archived}
        aria-label={caption ? `${label} ${caption}` : label}
        aria-description={status && statusLabels[status]}
        aria-controls={archived ? undefined : 'session-tabs'}
        title={archived ? label : page.title}
        disabled={!page.open || !active}
        onClick={page.open}
      >
        <span className="browser-task-bar">
          <SiteMark pixels={display.siteIconPixels} className="browser-task-site-icon" />
          <bdi>{recordOnly ? browserName : display.site || display.title}</bdi>
          {!recordOnly && (
            <span className="browser-task-surface">
              <HugeiconsIcon icon={BrowserIcon} size={13} aria-hidden="true" />
              {browserName}
            </span>
          )}
          {archived ? (
            <span>{closed ? '已关闭' : archived === 'unavailable' ? '暂不可用' : null}</span>
          ) : (
            <HugeiconsIcon icon={ArrowExpand01Icon} size={15} aria-hidden="true" />
          )}
        </span>
        <span className="browser-task-screen">
          <BrowserTaskPreview
            key={identity}
            readFrame={page.readFrame}
            active={active && !!page.open}
            live={live}
            archived={!!archived}
            released={page.control === 'released'}
          />
        </span>
        <span className="browser-task-caption">
          <bdi>{caption}</bdi>
          <span className="browser-task-status" aria-live="polite">
            {operating ? 'Agent 正在操作' : status && statusLabels[status]}
          </span>
        </span>
      </NativeButton>
    </div>
  );
}
