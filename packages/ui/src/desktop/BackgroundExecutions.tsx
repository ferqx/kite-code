import { ArrowRight01Icon, StopIcon, Tick02Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { ChildAgentIcon } from './ApprovalHeader';
import { Spinner } from './components/ui/spinner';
import { useDesktopDiagnostics } from './diagnostics';
import { displayText, useTranslation } from './i18n';
import { childAgentStatusLabels } from './ToolActivity';
import { Button } from './ui';

export interface BackgroundExecutionSummary {
  readonly activity?: string;
  readonly executionId: string;
  readonly displayName?: string;
  /** The originating Tool returned while this Shell Job was still active. */
  /** Stable original Store/child Session decoration; grants no navigation or control. */
  readonly childAgentIdentity?: string;
  readonly kind: 'shell' | 'service' | 'subagent';
  readonly status:
    | 'queued'
    | 'starting'
    | 'unknown'
    | 'restored'
    | 'running'
    | 'stopping'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'unavailable'
    | 'unconfirmed';
  readonly cleanupConfirmed: boolean;
  readonly canStop?: boolean;
  readonly cursor?: number;
  readonly sessionId?: string;
  readonly sessionRevision?: number;
  readonly ownerGeneration?: string;
  readonly revision?: number;
}

export interface BackgroundExecutionsProps {
  readonly id?: string;
  readonly executions: readonly BackgroundExecutionSummary[];
  readonly stale?: boolean;
  readonly busy?: boolean;
  readonly currentOnly?: boolean;
  readonly closeButton?: ReactNode;
  readonly overview?: ReactNode;
  readonly plan?: ReactNode;
  readonly references?: ReactNode;
  readonly stoppingExecutionId?: string;
  readonly onStop?: (execution: BackgroundExecutionSummary) => void;
  readonly shellDetails?: {
    readonly available: boolean;
    readonly onOpen: (execution: BackgroundExecutionSummary) => void;
  };
  readonly subagentDetails?: {
    readonly sessionIdsByExecutionId: ReadonlyMap<string, string>;
    readonly loading?: boolean;
    readonly error?: string;
    readonly onOpen: (childSessionId: string, executionId?: string) => void;
    readonly onRefresh: () => void;
  };
}

export function BackgroundExecutions({
  id,
  executions,
  stale,
  busy = false,
  currentOnly,
  closeButton,
  overview,
  plan,
  references,
  stoppingExecutionId,
  onStop,
  shellDetails,
  subagentDetails,
}: BackgroundExecutionsProps) {
  const uiText = useTranslation('activity');

  const diagnostics = useDesktopDiagnostics();
  if (currentOnly) {
    const shells = executions.filter(
      (execution) =>
        execution.kind === 'shell' &&
        (execution.status === 'running' || execution.status === 'stopping'),
    );
    const subagents = executions.filter((execution) => execution.kind === 'subagent');
    return (
      <section
        className="background-executions environment-information"
        id={id}
        data-stale={stale || undefined}
        aria-label={uiText('chatSummary')}
        aria-busy={busy || subagentDetails?.loading || undefined}
      >
        {closeButton && <header className="session-panel-close-row">{closeButton}</header>}
        {overview}
        {diagnostics && stale && (
          <p className="background-stale">{uiText('lastStateUnverified')}</p>
        )}
        <ExecutionGroup
          label={uiText('backgroundShell')}
          executions={shells}
          stoppingExecutionId={stoppingExecutionId}
          onStop={onStop}
          shellDetails={shellDetails}
          stopReadOnly={stale || busy}
          busy={busy}
        />
        <ExecutionGroup
          label={uiText('backgroundExecutionsSubagent')}
          executions={subagents}
          stale={stale}
          busy={busy}
          subagentDetails={subagentDetails}
        />
        {plan}
        {references}
        {subagentDetails?.error && (
          <p role="alert" className="background-execution-error">
            {subagentDetails.error}{' '}
            <Button className="ghost" size="xs" onClick={subagentDetails.onRefresh}>
              {uiText('retry')}
            </Button>
          </p>
        )}
      </section>
    );
  }
  if (!executions.length && (!stale || !diagnostics)) return null;
  return (
    <section
      className="background-executions"
      aria-label={uiText('backgroundTasks')}
      aria-busy={busy || undefined}
      data-stale={stale || undefined}
    >
      <header>
        <strong>{uiText('backgroundTasks')}</strong>
        {diagnostics && stale && (
          <span className="background-stale">{uiText('lastKnownStateWaitingToReconnect')}</span>
        )}
      </header>
      {executions.length === 0 ? (
        <p>{uiText('backgroundStatusUnavailableNoVerifiedLiveData')}</p>
      ) : (
        <ul>
          {executions.map((execution) => (
            <li key={execution.executionId}>
              <span>{kindLabel(execution.kind)}</span>
              <code>{execution.executionId}</code>
              <span>
                {execution.activity ??
                  backgroundExecutionStatusLabel(execution.status, execution.kind)}
              </span>
              <span>
                {execution.cleanupConfirmed
                  ? uiText('cleanupConfirmed')
                  : uiText('cleanupUnconfirmed')}
              </span>
              {execution.cursor !== undefined && (
                <span>
                  {uiText('cursor')}
                  {execution.cursor}
                </span>
              )}
              {onStop &&
                !stale &&
                execution.kind !== 'subagent' &&
                execution.status === 'running' && (
                  <Button
                    type="button"
                    disabled={busy || stoppingExecutionId === execution.executionId}
                    onClick={() => onStop(execution)}
                  >
                    {stoppingExecutionId === execution.executionId
                      ? uiText('stopRequestAccepted')
                      : uiText('stop')}
                  </Button>
                )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ExecutionGroup({
  label,
  executions,
  stoppingExecutionId,
  onStop,
  stopReadOnly,
  shellDetails,
  subagentDetails,
  stale,
  busy,
}: {
  readonly label: string;
  readonly executions: readonly BackgroundExecutionSummary[];
  readonly stoppingExecutionId?: string;
  readonly onStop?: (execution: BackgroundExecutionSummary) => void;
  readonly stopReadOnly?: boolean;
  readonly shellDetails?: BackgroundExecutionsProps['shellDetails'];
  readonly subagentDetails?: BackgroundExecutionsProps['subagentDetails'];
  readonly stale?: boolean;
  readonly busy: boolean;
}) {
  const uiText = useTranslation('activity');

  const diagnostics = useDesktopDiagnostics();
  if (executions.length === 0) return null;
  return (
    <section
      className="background-execution-group"
      aria-label={label}
      aria-busy={busy || subagentDetails?.loading || undefined}
    >
      <h3>{label}</h3>
      <ul>
        {executions.map((execution) => {
          const childSessionId = subagentDetails?.sessionIdsByExecutionId.get(
            execution.executionId,
          );
          const name =
            execution.displayName ??
            (diagnostics && execution.kind !== 'shell'
              ? execution.executionId
              : kindLabel(execution.kind));
          const status =
            execution.activity ?? backgroundExecutionStatusLabel(execution.status, execution.kind);
          const stopping = stoppingExecutionId === execution.executionId;
          const open = shellDetails
            ? () => shellDetails.onOpen(execution)
            : childSessionId
              ? () => subagentDetails?.onOpen(childSessionId, execution.executionId)
              : undefined;
          const childIcon =
            execution.kind === 'subagent' ? (
              <ChildAgentIcon
                identity={execution.childAgentIdentity}
                moving={
                  !stale &&
                  !busy &&
                  (execution.status === 'running' || execution.status === 'starting')
                }
              />
            ) : null;
          const row = (
            <>
              <span className="background-execution-identity">
                {childIcon}
                {execution.kind === 'shell' ||
                childSessionId ||
                execution.displayName ||
                !diagnostics ? (
                  <span
                    className="background-execution-name"
                    title={childSessionId ? undefined : name}
                  >
                    {name}
                  </span>
                ) : (
                  <code title={name}>{name}</code>
                )}
              </span>
              {(execution.kind === 'subagent' ||
                (execution.kind === 'shell' && execution.status === 'stopping')) && (
                <span className="background-execution-status" title={status}>
                  {execution.status === 'completed' && (
                    <HugeiconsIcon icon={Tick02Icon} aria-hidden="true" />
                  )}
                  {execution.status === 'running' && (
                    <span className="background-execution-running" aria-hidden="true" />
                  )}
                  {status}
                </span>
              )}
            </>
          );
          return (
            <li
              key={execution.childAgentIdentity ?? execution.executionId}
              data-execution-id={execution.executionId}
            >
              {open ? (
                <Button
                  variant="ghost"
                  type="button"
                  className="background-execution-detail background-execution-row"
                  title={childSessionId ? name : undefined}
                  aria-label={
                    shellDetails
                      ? uiText('shellDetails', [name])
                      : uiText('subagentDetails', [name])
                  }
                  aria-description={status}
                  disabled={shellDetails && !shellDetails.available}
                  onClick={open}
                >
                  {row}
                  <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" />
                </Button>
              ) : (
                <span className="background-execution-row">{row}</span>
              )}
              {onStop && execution.status === 'running' && execution.canStop !== false && (
                <Button
                  className="background-execution-stop"
                  variant="ghost"
                  size="icon-xs"
                  readOnly={stopReadOnly}
                  disabled={stopping}
                  aria-busy={stopping || undefined}
                  aria-label={stopping ? uiText('backgroundExecutionsStopping') : uiText('stop')}
                  aria-description={name}
                  title={
                    stopping
                      ? uiText('backgroundExecutionsStopping')
                      : uiText('backgroundExecutionsStop', [name])
                  }
                  onClick={() => onStop(execution)}
                >
                  {stopping ? (
                    <Spinner aria-hidden="true" />
                  ) : (
                    <HugeiconsIcon
                      icon={StopIcon}
                      fill="currentColor"
                      strokeWidth={0}
                      aria-hidden="true"
                    />
                  )}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function kindLabel(kind: BackgroundExecutionSummary['kind']): string {
  if (kind === 'subagent') return displayText('activity', 'subagent');
  return kind === 'service' ? displayText('activity', 'backgroundService') : 'Shell';
}

export function backgroundExecutionStatusLabel(
  status: BackgroundExecutionSummary['status'],
  kind?: BackgroundExecutionSummary['kind'],
): string {
  if (kind === 'subagent' && (status === 'starting' || status === 'running'))
    return childAgentStatusLabels.running;
  if (status === 'queued') return displayText('activity', 'queued');
  if (status === 'starting') return displayText('activity', 'starting');
  if (status === 'unknown') return displayText('activity', 'outcomeUnknown');
  if (status === 'restored') return displayText('activity', 'restoredHistoryReadOnly');
  if (status === 'unconfirmed') return displayText('activity', 'statusUnconfirmed');
  if (status === 'running') return displayText('activity', 'backgroundExecutionsRunning');
  if (status === 'stopping') return displayText('activity', 'stopping');
  if (status === 'completed') return displayText('activity', 'completed');
  if (status === 'cancelled') return displayText('activity', 'cancelled');
  if (status === 'failed') return displayText('activity', 'failed');
  return displayText('activity', 'backgroundExecutionsUnavailable');
}
