import {
  ComputerIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  Folder01Icon,
  GitBranchIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { memo } from 'react';
import { NativeButton } from './components/ui/button';
import { type ContextUsage, describeContextUsage, formatContextPercentage } from './context-usage';
import { displayText, useTranslation } from './i18n';
import { formatTokenQuantity } from './token-quantity';

const tokenGroups = () =>
  [
    ['mcpTools', displayText('activity', 'mcpTools')],
    ['systemTools', displayText('activity', 'systemTools')],
    ['systemPrompt', displayText('activity', 'systemPrompt')],
    ['skills', displayText('activity', 'skills')],
    ['messages', displayText('activity', 'chatMessages')],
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
  const uiText = useTranslation('activity');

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
        <div className="summary-detail-overflow">
          {uiText('listedCount', { count: names.length })}
        </div>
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
  const uiText = useTranslation('activity');

  const ChangeRow = onOpenChanges ? 'button' : 'div';
  const { branch, count } = changes;
  const fileLabel = label
    ? uiText('sessionSummaryOverviewFiles')
    : uiText('sessionSummaryOverviewChangedFiles');
  const status =
    changesStatus ??
    (changesError
      ? uiText('changesUnverified')
      : count === undefined
        ? `— ${fileLabel}`
        : count > 0
          ? label
            ? uiText('workspaceChangePanelsFiles', [count])
            : uiText('changedFileCount', { count })
          : branch
            ? undefined
            : uiText('noChanges'));
  const lineTotals =
    count !== 0 && !changesError && !changesStatus ? changes.lineTotals : undefined;
  const title = [label, branch].filter(Boolean).join(' · ');
  return (
    <ChangeRow
      className="summary-change-row"
      type={onOpenChanges ? 'button' : undefined}
      aria-label={
        onOpenChanges && (label || (branch && !status))
          ? uiText('viewChanges', [[title, status].filter(Boolean).join(' · ')])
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
            {uiText('added')}
            {lineTotals.added} {uiText('linesRemoved')}
            {lineTotals.removed} {uiText('lines')}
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

const ContextSummary = memo(function ContextSummary({
  context,
  contextPending,
}: {
  context?: ContextUsage;
  contextPending?: boolean;
}) {
  const uiText = useTranslation('activity');
  const usage = describeContextUsage(context);
  const { capacity, meterValue } = usage;
  const breakdown = context?.breakdown;
  // Older saved estimates may have independently counted category totals.
  const independent =
    breakdown &&
    breakdown.mcpTools +
      breakdown.systemTools +
      breakdown.systemPrompt +
      breakdown.projectFiles +
      breakdown.skills +
      breakdown.messages !==
      context?.totalInputTokens;
  return (
    <section className="summary-overview-section" aria-busy={contextPending || undefined}>
      <h3>
        {uiText(
          context?.forecastUnavailable
            ? 'lastActualContextUsage'
            : usage.lastActualDescription
              ? 'nextContextEstimateUsage'
              : 'context',
        )}
      </h3>
      <div className="summary-context-total">
        <strong>{usage.label}</strong>
        <span className="summary-secondary" title={usage.exactTokens}>
          {usage.details}
        </span>
      </div>
      <div className="summary-context-meter">
        {meterValue !== undefined && (
          <meter
            aria-label={uiText('contextUsage')}
            aria-valuetext={
              usage.forecastUnavailable || usage.previousEstimate ? usage.label : usage.percentage
            }
            min={0}
            max={capacity}
            value={meterValue}
          />
        )}
      </div>
      {usage.lastActualDescription && (
        <div className="summary-secondary">{usage.lastActualDescription}</div>
      )}
      {context?.reportedBaseline && independent && (
        <div className="summary-secondary" data-context-breakdown-basis="local-estimate">
          {uiText('contextBreakdownLocalEstimate')}
        </div>
      )}
      <dl className="summary-context-tokens">
        {tokenGroups().map(([key, label]) => {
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
  );
});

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
  environment?: { location?: string; project?: string; path?: string; branch?: string };
  onOpenFolder?: () => void;
  context?: ContextUsage;
  contextPending?: boolean;
  changes?: SummaryChanges;
  changesError?: boolean;
  changesPending?: boolean;
  onOpenChanges?: () => void;
  changeRows?: readonly (SummaryChangeRowProps & { id: string })[];
}) {
  const uiText = useTranslation('activity');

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
          <h3>{uiText('environment')}</h3>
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
                    aria-label={uiText('openInFileManager', [environment.project])}
                    data-read-gated="true"
                    disabled={!onOpenFolder}
                    onClick={onOpenFolder}
                  >
                    <HugeiconsIcon icon={Folder01Icon} aria-hidden="true" />
                    {projectLabel}
                    {onOpenFolder && <HugeiconsIcon icon={ExternalLinkIcon} aria-hidden="true" />}
                  </NativeButton>
                ) : (
                  <>
                    <HugeiconsIcon icon={Folder01Icon} aria-hidden="true" />
                    {projectLabel}
                  </>
                )}
              </li>
            )}
            {environment.branch && (
              <li>
                <HugeiconsIcon icon={GitBranchIcon} aria-hidden="true" />
                <span className="summary-folder-label" title={environment.branch}>
                  {environment.branch}
                </span>
              </li>
            )}
          </ul>
        </section>
      )}
      <ContextSummary context={context} contextPending={contextPending} />
      {(changeRows?.length || changes?.repository) && (
        <section className="summary-overview-section" aria-busy={changesPending || undefined}>
          <h3>{uiText('changes')}</h3>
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
