import { ArrowDown01Icon, ArrowRight02Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useId, useRef, useState } from 'react';
import { Button } from './components/ui/button';
import { Spinner } from './components/ui/spinner';
import {
  type ScheduledTaskRunSummary,
  type ScheduledTasksProps,
  scheduledTaskError,
} from './scheduled-task-types';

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

function RunTime({ label, value }: { label: string; value?: string }) {
  if (!value)
    return (
      <span className="scheduled-time-empty" aria-hidden="true">
        —
      </span>
    );
  return (
    <span className="scheduled-run-time">
      <span className="scheduled-time-label">{label} </span>
      {value}
    </span>
  );
}

function ScheduledRunRow({
  run,
  onOpen,
  opening,
  pending,
  error,
}: {
  run: ScheduledTaskRunSummary;
  onOpen?: () => void;
  opening: boolean;
  pending: boolean;
  error?: string;
}) {
  const reasonId = useId();
  const [expanded, setExpanded] = useState(false);
  const reason =
    run.status === 'cancelled' && run.error === 'cancel_requested' ? undefined : run.error;
  return (
    <li className={onOpen ? 'scheduled-history-row utility-page-row' : 'scheduled-history-row'}>
      <div className="scheduled-run-content">
        <div className="scheduled-run-summary">
          {run.sessionTitle ? (
            onOpen ? (
              <button
                type="button"
                className="scheduled-run-title scheduled-run-title-button"
                title={run.sessionTitle}
                aria-disabled={pending || undefined}
                onClick={onOpen}
              >
                {run.sessionTitle}
              </button>
            ) : (
              <span className="scheduled-run-title" title={run.sessionTitle}>
                {run.sessionTitle}
              </span>
            )
          ) : (
            <span className="scheduled-run-untitled">
              <span aria-hidden="true">—</span>
              <span className="sr-only">暂无会话名称</span>
            </span>
          )}
          {reason ? (
            <button
              type="button"
              className="scheduled-reason-toggle"
              aria-description={expanded ? '收起运行原因' : '查看运行原因'}
              aria-controls={reasonId}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <ScheduledRunStatus status={run.status} />
              <HugeiconsIcon icon={ArrowDown01Icon} aria-hidden="true" />
            </button>
          ) : (
            <ScheduledRunStatus status={run.status} />
          )}
        </div>
        <div className="scheduled-run-times">
          <RunTime label="开始" value={run.startedAt} />
          <RunTime label="结束" value={run.finishedAt} />
        </div>
        {reason && (
          <p className="scheduled-run-reason" id={reasonId} hidden={!expanded}>
            {scheduledTaskError(reason)}
          </p>
        )}
        {error && (
          <p className="scheduled-error" role="alert">
            {error}
          </p>
        )}
      </div>
      {onOpen && (
        <Button
          variant="plain"
          size="sm"
          className="scheduled-open-run"
          title="打开会话"
          aria-label={run.sessionTitle ? `打开会话：${run.sessionTitle}` : '打开会话'}
          aria-busy={opening || undefined}
          aria-disabled={pending || undefined}
          onClick={onOpen}
        >
          打开会话
          {opening ? (
            <Spinner size={14} aria-hidden="true" />
          ) : (
            <HugeiconsIcon icon={ArrowRight02Icon} aria-hidden="true" />
          )}
        </Button>
      )}
    </li>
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
  return (
    <>
      <div className="scheduled-history-columns" aria-hidden="true">
        <span className="scheduled-history-label">
          运行记录
          {runs.length > 0 && <span className="scheduled-count">{runs.length}</span>}
        </span>
        {runs.length > 0 && (
          <>
            <span>状态</span>
            <span>开始时间</span>
            <span>结束时间</span>
          </>
        )}
      </div>
      {!runs.length ? (
        <p className="scheduled-history-empty">暂无运行记录</p>
      ) : (
        <ol className="scheduled-history-list" aria-busy={openingRun !== undefined || undefined}>
          {runs.map((run) => (
            <ScheduledRunRow
              key={run.id}
              run={run}
              onOpen={run.sessionId && onOpenRun ? () => void openRun(run.id) : undefined}
              pending={openingRun !== undefined}
              opening={openingRun === run.id}
              error={error?.runId === run.id ? error.message : undefined}
            />
          ))}
        </ol>
      )}
    </>
  );
}
