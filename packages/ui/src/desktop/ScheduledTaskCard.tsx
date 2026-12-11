import {
  AlarmClockIcon,
  ArrowRight01Icon,
  Delete02Icon,
  Folder01Icon,
  MoreHorizontalIcon,
  PauseIcon,
  PencilEdit02Icon,
  PlayIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useRef, useState } from 'react';
import { NativeButton } from './components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { ButtonSpinner, Spinner } from './components/ui/spinner';
import { useErrorFeedback } from './error-feedback';
import {
  type ScheduledTaskMutation,
  type ScheduledTaskSummary,
  type ScheduledTasksProps,
  scheduledTaskError,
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
      if (reportError) reportError(`操作失败：${message}`);
      else setError(message);
    } finally {
      pendingRef.current = false;
      setPendingAction(undefined);
    }
  }
  return (
    <article ref={card} className="scheduled-card" aria-label={task.name} aria-busy={pending}>
      <header className="scheduled-card-header">
        <div className="scheduled-card-title">
          <h2>
            <NativeButton
              type="button"
              className="scheduled-card-open"
              data-scheduled-task-id={task.id}
              title={task.name}
              aria-description={task.hasUnreadCompletion ? '有新完成的运行' : undefined}
              onClick={() => onOpenTask(task.id)}
            >
              {task.name}
            </NativeButton>
          </h2>
          {task.status === 'paused' && <span className="scheduled-status">已暂停</span>}
        </div>
        {canEdit || onRunNow || onToggle || onDelete ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={menuTrigger}
                className="scheduled-card-menu-trigger"
                variant="ghost"
                size="icon-sm"
                aria-label={`${task.name}的更多操作`}
              >
                {pendingAction === 'menu' ? (
                  <Spinner size={14} aria-hidden="true" />
                ) : (
                  <>
                    <HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden="true" />
                    {completionDot}
                  </>
                )}
              </Button>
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
                  编辑
                </DropdownMenuItem>
              )}
              {onRunNow && (
                <DropdownMenuItem
                  disabled={pending}
                  onSelect={() => void perform(() => onRunNow(task.id))}
                >
                  <HugeiconsIcon icon={PlayIcon} aria-hidden="true" />
                  立即运行
                </DropdownMenuItem>
              )}
              {onToggle && (
                <DropdownMenuItem
                  disabled={pending}
                  onSelect={() => void perform(() => onToggle(task.id, task.status !== 'active'))}
                >
                  <HugeiconsIcon
                    icon={task.status === 'active' ? PauseIcon : PlayIcon}
                    aria-hidden="true"
                  />
                  {task.status === 'active' ? '暂停' : '启用'}
                </DropdownMenuItem>
              )}
              {onDelete && (canEdit || onRunNow || onToggle) && <DropdownMenuSeparator />}
              {onDelete && (
                <DropdownMenuItem disabled={pending} onSelect={() => setConfirmDelete(true)}>
                  <HugeiconsIcon icon={Delete02Icon} aria-hidden="true" />
                  删除
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          completionDot
        )}
      </header>
      <p className="scheduled-card-prompt" title={task.prompt}>
        {task.prompt}
      </p>
      <footer className="scheduled-card-footer">
        <div className="scheduled-card-schedule">
          <span className="scheduled-card-time">
            <HugeiconsIcon icon={AlarmClockIcon} aria-hidden="true" />
            {task.scheduleLabel}
          </span>
          {task.status === 'active' && task.nextRunAt && (
            <span className="scheduled-next-run">下次 {task.nextRunAt}</span>
          )}
        </div>
        <div className="scheduled-card-summary">
          <div className="scheduled-card-project">
            <span>
              <HugeiconsIcon icon={Folder01Icon} aria-hidden="true" />
              {task.workspaceLabel}
            </span>
            {task.environment === 'worktree' && <span>独立工作树</span>}
          </div>
          <span className="scheduled-card-history">
            {!!task.runs?.length && (
              <span className="scheduled-count">{task.runs.length} 次运行</span>
            )}
            <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" />
          </span>
        </div>
      </footer>
      {confirmDelete && onDelete && (
        <fieldset className="scheduled-delete-confirm" aria-label="确认删除定时任务">
          <div>
            <strong>删除定时任务？</strong>
            <p>已有会话将保留。</p>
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
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={pending}
              aria-busy={deleting || undefined}
              onClick={() => void perform(() => onDelete(task.id), 'delete')}
            >
              <ButtonSpinner active={deleting} />
              删除
            </Button>
          </div>
        </fieldset>
      )}
      {error && (
        <p className="scheduled-error" role="alert">
          操作失败：{error}
        </p>
      )}
    </article>
  );
}
