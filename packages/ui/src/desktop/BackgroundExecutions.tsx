import { ArrowRight01Icon, StopIcon, Tick02Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { ChildAgentIcon } from './ApprovalHeader';
import { Spinner } from './components/ui/spinner';
import { useDesktopDiagnostics } from './diagnostics';
import { childAgentStatusLabels } from './ToolActivity';
import { Button } from './ui';

export interface BackgroundExecutionSummary {
  readonly activity?: string;
  readonly executionId: string;
  readonly displayName?: string;
  /** The originating Tool returned while this Shell Job was still active. */
  readonly continued?: true;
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
  const diagnostics = useDesktopDiagnostics();
  if (currentOnly) {
    const shells = executions.filter(
      (execution) =>
        execution.kind === 'shell' &&
        (execution.status === 'running' ||
          (execution.continued && ['queued', 'starting', 'stopping'].includes(execution.status))),
    );
    const subagents = executions.filter((execution) => execution.kind === 'subagent');
    return (
      <section
        className="background-executions environment-information"
        id={id}
        data-stale={stale || undefined}
        aria-label="会话摘要"
        aria-busy={busy || subagentDetails?.loading || undefined}
      >
        {closeButton && <header className="session-panel-close-row">{closeButton}</header>}
        {overview}
        {diagnostics && stale && <p className="background-stale">上次状态 · 待核实</p>}
        <ExecutionGroup
          label="后台 Shell"
          executions={shells}
          stoppingExecutionId={stoppingExecutionId}
          onStop={onStop}
          shellDetails={shellDetails}
          stopReadOnly={stale || busy}
          busy={busy}
        />
        <ExecutionGroup
          label="子智能体"
          executions={subagents}
          busy={busy}
          subagentDetails={subagentDetails}
        />
        {plan}
        {references}
        {subagentDetails?.error && (
          <p role="alert" className="background-execution-error">
            {subagentDetails.error}{' '}
            <Button className="ghost" size="xs" onClick={subagentDetails.onRefresh}>
              重试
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
      aria-label="后台执行"
      aria-busy={busy || undefined}
      data-stale={stale || undefined}
    >
      <header>
        <strong>后台执行</strong>
        {diagnostics && stale && (
          <span className="background-stale">上次已知状态 · 等待重连刷新</span>
        )}
      </header>
      {executions.length === 0 ? (
        <p>后台状态当前不可用；没有可验证的实时执行数据。</p>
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
              <span>{execution.cleanupConfirmed ? '清理已确认' : '清理未确认'}</span>
              {execution.cursor !== undefined && <span>游标 {execution.cursor}</span>}
              {onStop &&
                !stale &&
                execution.kind !== 'subagent' &&
                execution.status === 'running' && (
                  <Button
                    type="button"
                    disabled={busy || stoppingExecutionId === execution.executionId}
                    onClick={() => onStop(execution)}
                  >
                    {stoppingExecutionId === execution.executionId ? '停止请求已受理' : '停止'}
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
  busy,
}: {
  readonly label: string;
  readonly executions: readonly BackgroundExecutionSummary[];
  readonly stoppingExecutionId?: string;
  readonly onStop?: (execution: BackgroundExecutionSummary) => void;
  readonly stopReadOnly?: boolean;
  readonly shellDetails?: BackgroundExecutionsProps['shellDetails'];
  readonly subagentDetails?: BackgroundExecutionsProps['subagentDetails'];
  readonly busy: boolean;
}) {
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
              <ChildAgentIcon identity={execution.childAgentIdentity} />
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
                (execution.continued && execution.status !== 'running')) && (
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
                    shellDetails ? `查看 Shell 详情：${name}` : `查看子 Agent 详情：${name}`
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
                  aria-label={stopping ? '停止中' : '停止'}
                  aria-description={name}
                  title={stopping ? '停止中' : `停止 ${name}`}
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
  if (kind === 'subagent') return '子 Agent';
  return kind === 'service' ? '后台服务' : 'Shell';
}

export function backgroundExecutionStatusLabel(
  status: BackgroundExecutionSummary['status'],
  kind?: BackgroundExecutionSummary['kind'],
): string {
  if (kind === 'subagent' && (status === 'starting' || status === 'running'))
    return childAgentStatusLabels.running;
  if (status === 'queued') return '排队中';
  if (status === 'starting') return '正在启动';
  if (status === 'unknown') return '结果未知';
  if (status === 'restored') return '恢复历史，只读';
  if (status === 'unconfirmed') return '状态待确认';
  if (status === 'running') return '运行中';
  if (status === 'stopping') return '正在停止';
  if (status === 'completed') return '已完成';
  if (status === 'cancelled') return '已取消';
  if (status === 'failed') return '失败';
  return '不可用';
}
