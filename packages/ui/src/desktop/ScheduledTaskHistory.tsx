import { ArrowDown01Icon, ArrowRight02Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useId, useRef, useState } from 'react';
import { Button } from './components/ui/button';
import { Spinner } from './components/ui/spinner';
import { displayText, useTranslation } from './i18n';

import {
  type ScheduledTaskRunSummary,
  type ScheduledTasksProps,
  scheduledTaskError,
} from './scheduled-task-types';

const runStatuses: Readonly<Record<string, { label: string; tone: string }>> = {
  queued: {
    get label() {
      return displayText('content', 'queued');
    },
    tone: 'neutral',
  },
  creating: {
    get label() {
      return displayText('content', 'creatingChat');
    },
    tone: 'neutral',
  },
  starting: {
    get label() {
      return displayText('content', 'starting');
    },
    tone: 'neutral',
  },
  running: {
    get label() {
      return displayText('content', 'running');
    },
    tone: 'active',
  },
  waiting: {
    get label() {
      return displayText('content', 'waiting');
    },
    tone: 'attention',
  },
  completed: {
    get label() {
      return displayText('content', 'completed');
    },
    tone: 'success',
  },
  failed: {
    get label() {
      return displayText('content', 'runFailed');
    },
    tone: 'error',
  },
  unknown: {
    get label() {
      return displayText('content', 'outcomeUnknown');
    },
    tone: 'attention',
  },
  cancelled: {
    get label() {
      return displayText('content', 'stopped');
    },
    tone: 'neutral',
  },
};

export function ScheduledRunStatus({ status }: { status: string }) {
  const localize = useTranslation('content');

  const presentation = runStatuses[status] ?? {
    label: localize('unknownStatus'),
    tone: 'attention',
  };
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
  const localize = useTranslation('content');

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
              <span className="sr-only">{localize('chatNameUnavailable')}</span>
            </span>
          )}
          {reason ? (
            <button
              type="button"
              className="scheduled-reason-toggle"
              aria-description={expanded ? localize('hideReason') : localize('viewReason')}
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
          <RunTime label={localize('start')} value={run.startedAt} />
          <RunTime label={localize('end')} value={run.finishedAt} />
        </div>
        {reason && (
          <p className="scheduled-run-reason" id={reasonId} hidden={!expanded}>
            {scheduledTaskError(reason)}
          </p>
        )}
        {error && (
          <p className="scheduled-error" role="alert">
            {scheduledTaskError(error)}
          </p>
        )}
      </div>
      {onOpen && (
        <Button
          variant="plain"
          size="sm"
          className="scheduled-open-run"
          title={localize('openChat')}
          aria-label={
            run.sessionTitle
              ? localize('scheduledTaskHistoryOpenChat', { 0: String(run.sessionTitle) })
              : localize('openChat')
          }
          aria-busy={opening || undefined}
          aria-disabled={pending || undefined}
          onClick={onOpen}
        >
          {localize('openChat')}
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
  readError,
  onOpenRun,
}: {
  taskId: string;
  runs?: readonly ScheduledTaskRunSummary[];
  readError?: string;
  onOpenRun?: ScheduledTasksProps['onOpenRun'];
}) {
  const localize = useTranslation('content');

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
      setError({ runId, message: failure instanceof Error ? failure.message : String(failure) });
    } finally {
      pending.current = false;
      setOpeningRun(undefined);
    }
  }
  return (
    <>
      <div className="scheduled-history-columns" aria-hidden="true">
        <span className="scheduled-history-label">
          {localize('runHistory')}
          {runs.length > 0 && <span className="scheduled-count">{runs.length}</span>}
        </span>
        {runs.length > 0 && (
          <>
            <span>{localize('status')}</span>
            <span>{localize('startTime')}</span>
            <span>{localize('endTime')}</span>
          </>
        )}
      </div>
      {readError && (
        <p className="scheduled-error" role="alert">
          {readError}
        </p>
      )}
      {!runs.length && !readError && (
        <p className="scheduled-history-empty">{localize('noRunsYet')}</p>
      )}
      {runs.length > 0 && (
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
