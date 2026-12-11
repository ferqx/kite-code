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

type SummaryChanges = {
  repository: boolean;
  branch?: string;
  count?: number;
  truncated: boolean;
  lineTotals?: { added: number; removed: number };
};

type SummaryChangeRowProps = {
  label?: string;
  changes: SummaryChanges;
  changesError?: boolean;
  changesStatus?: string;
  changesPending?: boolean;
  active?: boolean;
  onOpenChanges?: () => void;
};

function SummaryChangeRow({
  label,
  changes,
  changesError,
  changesStatus,
  changesPending,
  active,
  onOpenChanges,
}: SummaryChangeRowProps) {
  const ChangeRow = onOpenChanges ? 'button' : 'div';
  const { branch, count } = changes;
  const fileLabel = label ? '个文件' : '个变更文件';
  const status =
    changesStatus ??
    (changesError
      ? '变更待核实'
      : count === undefined
        ? `— ${fileLabel}`
        : count > 0
          ? `${count} ${fileLabel}`
          : branch
            ? undefined
            : '暂无变更');
  const lineTotals =
    count !== 0 && !changesError && !changesStatus ? changes.lineTotals : undefined;
  const title = [label, branch].filter(Boolean).join(' · ');
  return (
    <ChangeRow
      className="summary-change-row"
      type={onOpenChanges ? 'button' : undefined}
      aria-label={
        onOpenChanges && (label || (branch && !status))
          ? `查看变更 · ${[title, status].filter(Boolean).join(' · ')}`
          : undefined
      }
      aria-pressed={onOpenChanges && label ? !!active : undefined}
      aria-busy={changesPending || undefined}
      onClick={onOpenChanges}
    >
      <HugeiconsIcon icon={label || branch ? GitBranchIcon : FileDiffIcon} aria-hidden="true" />
      {title && (
        <span className="summary-change-branch" title={title}>
          {label && (
            <span className="summary-secondary">
              {label}
              {branch && ' · '}
            </span>
          )}
          {branch}
        </span>
      )}
      {status && (
        <span
          className={count ? 'summary-change-status' : 'summary-change-status summary-secondary'}
        >
          {status}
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
  changeRows,
}: {
  environment?: { location?: string; project?: string; path?: string };
  onOpenFolder?: () => void;
  context?: ContextUsage;
  contextPending?: boolean;
  changes?: SummaryChanges;
  changesError?: boolean;
  changesPending?: boolean;
  onOpenChanges?: () => void;
  changeRows?: readonly (SummaryChangeRowProps & { id: string })[];
}) {
  const usage = describeContextUsage(context);
  const { capacity, meterValue } = usage;
  const breakdown = context?.breakdown;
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
      {(changeRows?.length || changes?.repository) && (
        <section className="summary-overview-section" aria-busy={changesPending || undefined}>
          <h3>变更</h3>
          {changeRows?.length
            ? changeRows.map(({ id, ...row }) => <SummaryChangeRow key={id} {...row} />)
            : changes?.repository && (
                <SummaryChangeRow
                  changes={changes}
                  changesError={changesError}
                  onOpenChanges={onOpenChanges}
                />
              )}
        </section>
      )}
    </div>
  );
}
