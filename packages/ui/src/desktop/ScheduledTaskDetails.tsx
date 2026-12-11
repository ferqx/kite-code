import { ArrowLeft01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ScrollArea } from './components/ui/scroll-area';
import { ScheduledTaskHistory } from './ScheduledTaskHistory';
import type { ScheduledTaskSummary, ScheduledTasksProps } from './scheduled-task-types';
import { Button } from './ui';

export function ScheduledTaskDetails({
  task,
  backHref,
  backLinkHost,
  onBack,
  onEdit,
  onOpenRun,
}: {
  task: ScheduledTaskSummary;
  backHref: string;
  backLinkHost?: HTMLElement | null;
  onBack: () => void;
  onEdit?: (trigger: HTMLButtonElement) => void;
  onOpenRun?: ScheduledTasksProps['onOpenRun'];
}) {
  const headingId = useId();
  const historyId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const content = useRef<HTMLElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const detail = content.current;
    const scroll = scrollArea.current;
    if (!backLinkHost || !detail || !scroll) return;
    const update = () => {
      const host = backLinkHost.getBoundingClientRect();
      const inset = Math.max(0, detail.getBoundingClientRect().left - host.left);
      // A percentage uses the same coordinates even when the Windows titlebar has its own zoom.
      const start = host.width ? (100 * inset) / host.width : 0;
      backLinkHost.style.setProperty('--scheduled-back-inset', `${start}%`);
    };
    update();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    observer?.observe(backLinkHost);
    observer?.observe(scroll);
    observer?.observe(detail);
    return () => {
      observer?.disconnect();
      backLinkHost.style.removeProperty('--scheduled-back-inset');
    };
  }, [backLinkHost]);
  const backLink = (
    <a
      className="scheduled-back-link"
      href={backHref}
      onClick={(event) => {
        event.preventDefault();
        onBack();
      }}
    >
      <HugeiconsIcon icon={ArrowLeft01Icon} size={14} aria-hidden="true" />
      返回定时任务
    </a>
  );
  return (
    <ScrollArea
      ref={scrollArea}
      className="scheduled-scroll"
      nativeScrollbars
      viewportClassName="utility-page-scrollbar"
    >
      {backLinkHost && createPortal(backLink, backLinkHost)}
      <section
        ref={content}
        className="scheduled-detail utility-page-content"
        aria-labelledby={headingId}
      >
        {backLinkHost === undefined && backLink}
        <header className="scheduled-detail-header">
          <h1 id={headingId} ref={heading} tabIndex={-1}>
            {task.name}
          </h1>
          {onEdit && <Button onClick={(event) => onEdit(event.currentTarget)}>编辑</Button>}
        </header>
        <p className="scheduled-detail-prompt">{task.prompt}</p>
        <dl className="scheduled-detail-facts">
          <div>
            <dt>运行安排</dt>
            <dd>{task.scheduleLabel}</dd>
          </div>
          <div>
            <dt>项目</dt>
            <dd>{task.workspaceLabel}</dd>
          </div>
          {task.status === 'paused' && (
            <div>
              <dt>状态</dt>
              <dd>已暂停</dd>
            </div>
          )}
          {task.status === 'active' && task.nextRunAt && (
            <div>
              <dt>下次运行</dt>
              <dd>{task.nextRunAt}</dd>
            </div>
          )}
        </dl>
        <section className="scheduled-detail-history" aria-labelledby={historyId}>
          <h2 id={historyId}>运行记录</h2>
          <ScheduledTaskHistory taskId={task.id} runs={task.runs} onOpenRun={onOpenRun} />
        </section>
      </section>
    </ScrollArea>
  );
}
