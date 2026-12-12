import {
  AlarmClockIcon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  Calendar03Icon,
  ComputerIcon,
  Folder01Icon,
  PauseIcon,
  PencilEdit02Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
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
  const promptId = useId();
  const [showPrompt, setShowPrompt] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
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
      className="scheduled-scroll"
      nativeScrollbars
      viewportClassName="utility-page-scrollbar"
    >
      {backLinkHost && createPortal(backLink, backLinkHost)}
      <section
        className="scheduled-detail utility-page-content utility-page-top"
        aria-labelledby={headingId}
      >
        {backLinkHost === undefined && backLink}
        <header className="scheduled-detail-header utility-page-heading">
          <h1 id={headingId} ref={heading} tabIndex={-1}>
            {task.name}
          </h1>
          {onEdit && (
            <Button
              variant="ghost"
              aria-label="编辑"
              title="编辑"
              className="scheduled-detail-edit"
              onClick={(event) => onEdit(event.currentTarget)}
            >
              <HugeiconsIcon icon={PencilEdit02Icon} aria-hidden="true" />
              编辑
            </Button>
          )}
        </header>
        <div className="scheduled-detail-facts">
          <dl>
            <div>
              <dt>
                <HugeiconsIcon
                  icon={task.draft?.workspaceId === null ? ComputerIcon : Folder01Icon}
                  aria-hidden="true"
                />
                <span className="sr-only">项目</span>
              </dt>
              <dd>{task.workspaceLabel}</dd>
            </div>
            <div>
              <dt>
                <HugeiconsIcon icon={AlarmClockIcon} aria-hidden="true" />
                <span className="sr-only">运行安排</span>
              </dt>
              <dd>{task.scheduleLabel}</dd>
            </div>
            {task.status === 'paused' && (
              <div>
                <dt>
                  <HugeiconsIcon icon={PauseIcon} aria-hidden="true" />
                  <span className="sr-only">状态</span>
                </dt>
                <dd>已暂停</dd>
              </div>
            )}
            {task.status === 'active' && task.nextRunAt && (
              <div>
                <dt>
                  <HugeiconsIcon icon={Calendar03Icon} aria-hidden="true" />
                  下次运行
                </dt>
                <dd>{task.nextRunAt}</dd>
              </div>
            )}
          </dl>
          {task.prompt && (
            <button
              type="button"
              className="scheduled-description-toggle"
              aria-controls={promptId}
              aria-expanded={showPrompt}
              onClick={() => setShowPrompt(!showPrompt)}
            >
              {showPrompt ? '收起说明' : '查看说明'}
              <HugeiconsIcon icon={ArrowDown01Icon} aria-hidden="true" />
            </button>
          )}
        </div>
        <p id={promptId} className="scheduled-detail-prompt" hidden={!showPrompt}>
          {task.prompt}
        </p>
        <section className="scheduled-detail-history" aria-label="运行记录">
          <ScheduledTaskHistory taskId={task.id} runs={task.runs} onOpenRun={onOpenRun} />
        </section>
      </section>
    </ScrollArea>
  );
}
