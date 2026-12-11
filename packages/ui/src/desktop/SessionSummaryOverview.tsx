import {
  ComputerIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  Folder01Icon,
  GitBranchIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { NativeButton } from './components/ui/button';
import { type ContextUsage, describeContextUsage, formatContextPercentage } from './context-usage';
import { formatTokenQuantity } from './token-quantity';

const tokenGroups = [
  ['mcpTools', 'MCP 工具'],
  ['systemTools', '系统工具'],
  ['systemPrompt', '系统提示词'],
  ['skills', '技能'],
  ['messages', '会话消息'],
] as const;

function ContextItems({
  label,
  count,
  names,
}: {
  label: string;
  count: number;
  names: readonly string[];
}) {
  if (!names.length)
    return (
      <span title={`${label} · ${count}`}>
        {label} · {count}
      </span>
    );
  return (
    <details className="summary-context-items">
      <summary title={`${label} · ${count}`}>
        {label} · {count}
      </summary>
      <ul>
        {names.map((name, index) => (
          <li key={`${index}-${name}`} title={name}>
            {name}
          </li>
        ))}
      </ul>
      {count > names.length && (
        <div className="summary-detail-overflow">已列出 {names.length} 项</div>
      )}
    </details>
  );
}

/** Session facts supplied by the same authorized readers as the composer and Git tab. */
export function SessionSummaryOverview({
  environment,
  onOpenFolder,
  context,
  contextPending,
  changes,
  changesError,
  changesPending,
  onOpenChanges,
}: {
  environment?: { location?: string; project?: string; path?: string };
  onOpenFolder?: () => void;
  context?: ContextUsage;
  contextPending?: boolean;
  changes?: {
    repository: boolean;
    branch?: string;
    count?: number;
    truncated: boolean;
    lineTotals?: { added: number; removed: number };
  };
  changesError?: boolean;
  changesPending?: boolean;
  onOpenChanges?: () => void;
}) {
  const ChangeRow = onOpenChanges ? 'button' : 'div';
  const usage = describeContextUsage(context);
  const { capacity, meterValue } = usage;
  const breakdown = context?.breakdown;
  const branch = changes?.branch;
  const changeStatus = changesError
    ? '变更待核实'
    : changes?.count === undefined
      ? '— 个变更文件'
      : changes.count > 0
        ? `${changes.count} 个变更文件`
        : branch
          ? undefined
          : '暂无变更';
  const lineTotals = changes?.count !== 0 && !changesError ? changes?.lineTotals : undefined;
  const projectLabel = environment?.project && (
    <span
      className="summary-folder-label"
      title={
        environment.path ? `${environment.project} · ${environment.path}` : environment.project
      }
    >
      {environment.project}
      {environment.path && <span className="summary-secondary"> · {environment.path}</span>}
    </span>
  );
  return (
    <div className="session-summary-overview">
      {environment && (
        <section className="summary-overview-section">
          <h3>环境</h3>
          <ul className="summary-environment-rows">
            {environment.location && (
              <li>
                <HugeiconsIcon icon={ComputerIcon} aria-hidden="true" />
                <span>{environment.location}</span>
              </li>
            )}
            {environment.project && (
              <li>
                {environment.location || onOpenFolder ? (
                  <NativeButton
                    type="button"
                    className="summary-folder-row"
                    aria-label={`${environment.project}，在文件管理器中打开`}
                    data-read-gated="true"
                    disabled={!onOpenFolder}
                    onClick={onOpenFolder}
                  >
                    <HugeiconsIcon icon={Folder01Icon} aria-hidden="true" />
                    {projectLabel}
                    {(environment.path || onOpenFolder) && (
                      <HugeiconsIcon icon={ExternalLinkIcon} aria-hidden="true" />
                    )}
                  </NativeButton>
                ) : (
                  <>
                    <HugeiconsIcon icon={Folder01Icon} aria-hidden="true" />
                    {projectLabel}
                  </>
                )}
              </li>
            )}
          </ul>
        </section>
      )}
      <section className="summary-overview-section" aria-busy={contextPending || undefined}>
        <h3>上下文</h3>
        <div className="summary-context-total">
          <strong>{usage.label}</strong>
          <span className="summary-secondary" title={usage.exactTokens}>
            {usage.details}
          </span>
        </div>
        <div className="summary-context-meter">
          {meterValue !== undefined && (
            <meter
              aria-label="上下文占用"
              aria-valuetext={usage.percentage}
              min={0}
              max={capacity}
              value={meterValue}
            />
          )}
        </div>
        <dl className="summary-context-tokens">
          {tokenGroups.map(([key, label]) => {
            const tokens =
              breakdown &&
              (key === 'systemPrompt'
                ? breakdown.systemPrompt + breakdown.projectFiles
                : breakdown[key]);
            const percentage =
              tokens === undefined || capacity === undefined
                ? undefined
                : formatContextPercentage(tokens / capacity);
            return (
              <div key={key} data-kind={key}>
                <dt>
                  {key === 'mcpTools' && breakdown?.mcpToolCount ? (
                    <ContextItems
                      label={label}
                      count={breakdown.mcpToolCount}
                      names={breakdown.mcpToolNames}
                    />
                  ) : (
                    <span title={label}>{label}</span>
                  )}
                </dt>
                <dd title={tokens === undefined ? undefined : `${tokens} tokens`}>
                  {tokens === undefined ? '—' : formatTokenQuantity(tokens)}
                </dd>
                <dd title={percentage}>{percentage ?? '—'}</dd>
              </div>
            );
          })}
        </dl>
      </section>
      {changes?.repository && (
        <section className="summary-overview-section" aria-busy={changesPending || undefined}>
          <h3>变更</h3>
          <ChangeRow
            className="summary-change-row"
            type={onOpenChanges ? 'button' : undefined}
            aria-label={
              onOpenChanges && branch && !changeStatus ? `查看变更 · ${branch}` : undefined
            }
            onClick={onOpenChanges}
          >
            <HugeiconsIcon icon={branch ? GitBranchIcon : FileDiffIcon} aria-hidden="true" />
            {branch && (
              <span className="summary-change-branch" title={branch}>
                {branch}
              </span>
            )}
            {changeStatus && (
              <span
                className={
                  changes.count
                    ? 'summary-change-status'
                    : 'summary-change-status summary-secondary'
                }
              >
                {changeStatus}
              </span>
            )}
            {lineTotals && (
              <span className="summary-change-line-counts">
                <span className="sr-only">
                  新增 {lineTotals.added} 行，删除 {lineTotals.removed} 行
                </span>
                <span aria-hidden="true" data-delta="added">
                  +{lineTotals.added}
                </span>
                <span aria-hidden="true" data-delta="removed">
                  −{lineTotals.removed}
                </span>
              </span>
            )}
          </ChangeRow>
        </section>
      )}
    </div>
  );
}
