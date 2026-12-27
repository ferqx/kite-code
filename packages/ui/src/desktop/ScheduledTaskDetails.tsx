import {
  AiSchedulingIcon,
  ArrowDown01Icon,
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
import { useTranslation } from './i18n';

import { ScheduledTaskHistory } from './ScheduledTaskHistory';
import {
  type ScheduledTaskSummary,
  type ScheduledTasksProps,
  scheduledWorktreeLabel,
} from './scheduled-task-types';
import { UtilityBackLink } from './UtilityBackLink';
import { Button } from './ui';

export function ScheduledTaskDetails({
  task,
  readError,
  backHref,
  backLinkHost,
  onBack,
  onEdit,
  onOpenRun,
}: {
  task: ScheduledTaskSummary;
  readError?: string;
  backHref: string;
  backLinkHost?: HTMLElement | null;
  onBack: () => void;
  onEdit?: (trigger: HTMLButtonElement) => void;
  onOpenRun?: ScheduledTasksProps['onOpenRun'];
}) {
  const localize = useTranslation('content');
  const worktree = scheduledWorktreeLabel(task);
  const project = worktree ? `${task.workspaceLabel} · ${worktree}` : task.workspaceLabel;

  const headingId = useId();
  const promptId = useId();
  const [showPrompt, setShowPrompt] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  const backLink = (
    <UtilityBackLink href={backHref} onBack={onBack} label={localize('backToScheduledTasks')} />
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
              aria-label={localize('edit')}
              title={localize('edit')}
              className="scheduled-detail-edit"
              onClick={(event) => onEdit(event.currentTarget)}
            >
              <HugeiconsIcon icon={PencilEdit02Icon} aria-hidden="true" />
              {localize('edit')}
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
                <span className="sr-only">{localize('project')}</span>
              </dt>
              <dd title={project}>{project}</dd>
            </div>
            <div>
              <dt>
                <HugeiconsIcon icon={AiSchedulingIcon} aria-hidden="true" />
                <span className="sr-only">{localize('schedule')}</span>
              </dt>
              <dd>{task.scheduleLabel}</dd>
            </div>
            {task.status === 'paused' && (
              <div>
                <dt>
                  <HugeiconsIcon icon={PauseIcon} aria-hidden="true" />
                  <span className="sr-only">{localize('status')}</span>
                </dt>
                <dd>{localize('paused')}</dd>
              </div>
            )}
            {task.status === 'active' && task.nextRunAt && (
              <div>
                <dt>
                  <HugeiconsIcon icon={Calendar03Icon} aria-hidden="true" />
                  {localize('nextRun')}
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
              {showPrompt ? localize('hideInstructions') : localize('viewInstructions')}
              <HugeiconsIcon icon={ArrowDown01Icon} aria-hidden="true" />
            </button>
          )}
        </div>
        <p id={promptId} className="scheduled-detail-prompt" hidden={!showPrompt}>
          {task.prompt}
        </p>
        <section className="scheduled-detail-history" aria-label={localize('runHistory')}>
          <ScheduledTaskHistory
            taskId={task.id}
            runs={task.runs}
            readError={readError}
            onOpenRun={onOpenRun}
          />
        </section>
      </section>
    </ScrollArea>
  );
}
