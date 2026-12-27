import {
  AiSchedulingIcon,
  ComputerIcon,
  Delete02Icon,
  Folder01Icon,
  MoreHorizontalIcon,
  PauseIcon,
  PencilEdit02Icon,
  PlayIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useRef, useState } from 'react';
import { Button as IconButton, NativeButton } from './components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { ButtonSpinner, Spinner } from './components/ui/spinner';
import { useErrorFeedback } from './error-feedback';
import { useTranslation } from './i18n';
import {
  type ScheduledTaskMutation,
  type ScheduledTaskSummary,
  type ScheduledTasksProps,
  scheduledTaskError,
  scheduledWorktreeLabel,
} from './scheduled-task-types';
import { Button } from './ui';

export function ScheduledTaskCard({
  task,
  props,
  onEditTask,
  onOpenTask,
}: {
  task: ScheduledTaskSummary;
  props: ScheduledTasksProps;
  onEditTask: (task: ScheduledTaskSummary, trigger: HTMLButtonElement) => void;
  onOpenTask: (id: string) => void;
}) {
  const localize = useTranslation('content');
  const worktree = scheduledWorktreeLabel(task);

  const { onRunNow, onToggle, onDelete } = props;
  const canEdit = !!props.onUpdate && !!task.draft;
  const completionDot = task.hasUnreadCompletion && (
    <span className="scheduled-card-completion-dot" aria-hidden="true" />
  );
  const [pendingAction, setPendingAction] = useState<'menu' | 'delete'>(),
    pendingRef = useRef(false);
  const pending = pendingAction !== undefined;
  const deleting = pendingAction === 'delete';
  const [error, setError] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const card = useRef<HTMLElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const editOnMenuClose = useRef(false);
  const reportError = useErrorFeedback();
  async function perform(action: () => ScheduledTaskMutation, kind: 'menu' | 'delete' = 'menu') {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPendingAction(kind);
    setError(undefined);
    try {
      await action();
      setConfirmDelete(false);
    } catch (failure) {
      if (!card.current?.isConnected) return;
      const message = scheduledTaskError(failure);
      if (reportError) reportError(localize('actionFailed', { 0: String(message) }));
      else setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      pendingRef.current = false;
      setPendingAction(undefined);
    }
  }
  return (
    <article
      ref={card}
      className="scheduled-card utility-page-row"
      aria-label={task.name}
      aria-busy={pending}
    >
      <HugeiconsIcon className="scheduled-card-icon" icon={AiSchedulingIcon} aria-hidden="true" />
      <header className="scheduled-card-title">
        <h2>
          <NativeButton
            type="button"
            className="scheduled-card-open"
            data-scheduled-task-id={task.id}
            title={`${task.name}\n${task.prompt}`}
            aria-description={task.hasUnreadCompletion ? localize('newCompletedRun') : undefined}
            onClick={() => onOpenTask(task.id)}
          >
            {task.name}
          </NativeButton>
        </h2>
        <p className="scheduled-card-prompt">{task.prompt}</p>
      </header>
      <div className="scheduled-card-project">
        <HugeiconsIcon
          icon={task.draft?.workspaceId === null ? ComputerIcon : Folder01Icon}
          aria-hidden="true"
        />
        <span title={task.workspaceLabel}>{task.workspaceLabel}</span>
        {worktree && <span title={worktree}>{worktree}</span>}
      </div>
      <div className="scheduled-card-schedule">
        <span className="scheduled-card-time">{task.scheduleLabel}</span>
        {task.status === 'paused' ? (
          <span className="scheduled-status">{localize('paused')}</span>
        ) : task.nextRunAt ? (
          <span className="scheduled-next-run">{localize('next', { time: task.nextRunAt })}</span>
        ) : null}
      </div>
      <span className="scheduled-card-history">
        {task.runs?.length ? (
          <span className="scheduled-count">{localize('runs', { count: task.runs.length })}</span>
        ) : (
          <>
            <span aria-hidden="true">—</span>
            <span className="sr-only">{localize('noRunsYet')}</span>
          </>
        )}
      </span>
      <div className="scheduled-card-actions">
        {canEdit || onRunNow || onToggle || onDelete ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                ref={menuTrigger}
                className="scheduled-card-menu-trigger"
                variant="plain"
                size="icon"
                aria-label={localize('scheduledTaskCardMoreActionsFor', { 0: String(task.name) })}
              >
                {pendingAction === 'menu' ? (
                  <Spinner size={14} aria-hidden="true" />
                ) : (
                  <>
                    <HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden="true" />
                    {completionDot}
                  </>
                )}
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              className="scheduled-task-menu"
              align="end"
              onCloseAutoFocus={(event) => {
                if (!editOnMenuClose.current) return;
                editOnMenuClose.current = false;
                const trigger = menuTrigger.current;
                if (!trigger || !canEdit) return;
                event.preventDefault();
                trigger.focus({ preventScroll: true });
                onEditTask(task, trigger);
              }}
            >
              {canEdit && (
                <DropdownMenuItem
                  disabled={pending}
                  onSelect={() => {
                    editOnMenuClose.current = true;
                  }}
                >
                  <HugeiconsIcon icon={PencilEdit02Icon} aria-hidden="true" />
                  {localize('edit')}
                </DropdownMenuItem>
              )}
              {onRunNow && (
                <DropdownMenuItem
                  disabled={pending || task.draft?.modelId === ''}
                  onSelect={() => void perform(() => onRunNow(task.id))}
                >
                  <HugeiconsIcon icon={PlayIcon} aria-hidden="true" />
                  {localize('runNow')}
                </DropdownMenuItem>
              )}
              {onToggle && (
                <DropdownMenuItem
                  disabled={pending || task.draft?.modelId === ''}
                  onSelect={() => void perform(() => onToggle(task.id, task.status !== 'active'))}
                >
                  <HugeiconsIcon
                    icon={task.status === 'active' ? PauseIcon : PlayIcon}
                    aria-hidden="true"
                  />
                  {task.status === 'active' ? localize('pause') : localize('enable')}
                </DropdownMenuItem>
              )}
              {onDelete && (canEdit || onRunNow || onToggle) && <DropdownMenuSeparator />}
              {onDelete && (
                <DropdownMenuItem disabled={pending} onSelect={() => setConfirmDelete(true)}>
                  <HugeiconsIcon icon={Delete02Icon} aria-hidden="true" />
                  {localize('delete')}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          completionDot
        )}
      </div>
      {confirmDelete && onDelete && (
        <fieldset className="scheduled-delete-confirm" aria-label={localize('confirmTaskDeletion')}>
          <div>
            <strong>{localize('deleteScheduledTask')}</strong>
            <p>{localize('existingChatsWillBeKept')}</p>
          </div>
          <div className="scheduled-confirm-actions">
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => {
                setConfirmDelete(false);
                menuTrigger.current?.focus({ preventScroll: true });
              }}
            >
              {localize('cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={pending}
              aria-busy={deleting || undefined}
              onClick={() => void perform(() => onDelete(task.id), 'delete')}
            >
              <ButtonSpinner active={deleting} />
              {localize('delete')}
            </Button>
          </div>
        </fieldset>
      )}
      {error && (
        <p className="scheduled-error" role="alert">
          {localize('scheduledTaskCardActionFailed')}
          {scheduledTaskError(error)}
        </p>
      )}
    </article>
  );
}
