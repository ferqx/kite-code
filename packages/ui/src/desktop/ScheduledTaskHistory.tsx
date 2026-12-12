import { useRef, useState } from 'react';
import { Spinner } from './components/ui/spinner';
import {
  type ScheduledTaskRunSummary,
  type ScheduledTasksProps,
  scheduledTaskError,
} from './scheduled-task-types';
import { Button } from './ui';

const runStatuses: Readonly<Record<string, { label: string; tone: string }>> = {
  queued: { label: '排队中', tone: 'neutral' },
  creating: { label: '创建会话中', tone: 'neutral' },
  starting: { label: '启动中', tone: 'neutral' },
  running: { label: '运行中', tone: 'active' },
  waiting: { label: '等待中', tone: 'attention' },
  completed: { label: '已完成', tone: 'success' },
  failed: { label: '运行失败', tone: 'error' },
  unknown: { label: '结果未知', tone: 'attention' },
  cancelled: { label: '已停止', tone: 'neutral' },
};

export function ScheduledRunStatus({ status }: { status: string }) {
  const presentation = runStatuses[status] ?? { label: '状态未知', tone: 'attention' };
  return (
    <span className="scheduled-run-status" data-tone={presentation.tone}>
      <i aria-hidden="true" />
      {presentation.label}
    </span>
  );
}

export function ScheduledTaskHistory({
  taskId,
  runs = [],
  onOpenRun,
}: {
  taskId: string;
  runs?: readonly ScheduledTaskRunSummary[];
  onOpenRun?: ScheduledTasksProps['onOpenRun'];
}) {
  const pending = useRef(false);
  const [openingRun, setOpeningRun] = useState<string>();
  const [error, setError] = useState<{ runId: string; message: string }>();
  async function openRun(runId: string) {
    if (!onOpenRun || pending.current) return;
    pending.current = true;
    setOpeningRun(runId);
    setError(undefined);
    try {
      await onOpenRun(taskId, runId);
    } catch (failure) {
      setError({ runId, message: scheduledTaskError(failure) });
    } finally {
      pending.current = false;
      setOpeningRun(undefined);
    }
  }
  if (!runs.length) return <p className="scheduled-history-empty">暂无运行记录</p>;
  return (
    <ol className="scheduled-history-list" aria-busy={openingRun !== undefined || undefined}>
      {runs.map((run) => {
        const canOpen = !!run.sessionId && !!onOpenRun;
        const open = () => void openRun(run.id);
        return (
          <li className="scheduled-history-row" key={run.id}>
            <div className="scheduled-run-content">
              <div className="scheduled-run-summary">
                {run.sessionTitle &&
                  (canOpen ? (
                    <button
                      type="button"
                      className="scheduled-run-title scheduled-run-title-button"
                      title={run.sessionTitle}
                      aria-disabled={openingRun !== undefined || undefined}
                      onClick={open}
                    >
                      {run.sessionTitle}
                    </button>
                  ) : (
                    <span className="scheduled-run-title" title={run.sessionTitle}>
                      {run.sessionTitle}
                    </span>
                  ))}
                <ScheduledRunStatus status={run.status} />
              </div>
              {(run.startedAt || run.finishedAt) && (
                <div className="scheduled-run-times">
                  {run.startedAt && <span>开始 {run.startedAt}</span>}
                  {run.finishedAt && <span>结束 {run.finishedAt}</span>}
                </div>
              )}
              {run.error && !(run.status === 'cancelled' && run.error === 'cancel_requested') && (
                <p className="scheduled-run-reason">{scheduledTaskError(run.error)}</p>
              )}
              {error?.runId === run.id && (
                <p className="scheduled-error" role="alert">
                  {error.message}
                </p>
              )}
            </div>
            {canOpen && (
              <Button
                variant="ghost"
                className="scheduled-open-run"
                aria-label={run.sessionTitle ? `打开会话：${run.sessionTitle}` : undefined}
                aria-disabled={openingRun !== undefined || undefined}
                onClick={open}
              >
                {openingRun === run.id && <Spinner size={12} aria-hidden="true" />}
                打开会话
              </Button>
            )}
          </li>
        );
      })}
    </ol>
  );
}
