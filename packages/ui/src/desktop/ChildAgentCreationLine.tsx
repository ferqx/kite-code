import { ArrowDown01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { translate } from '@kite-ai/i18n';
import { Fragment, type ReactNode, useId } from 'react';
import { ChildAgentIcon, useChildAgentAppearance } from './ApprovalHeader';
import { NativeButton } from './components/ui/button';
import {
  Trace,
  TraceCollapsible,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from './components/ui/trace';
import { DeferredProcessContent } from './DeferredProcessContent';
import { type Language, useLanguage, useTranslation } from './i18n';
import {
  type ChildAgentActivity,
  childAgentCreatedLabel,
  childAgentStatusLabels,
} from './ToolActivity';

type Creation = {
  key: string;
  dispatchId?: string;
  identity?: string;
  name: string;
  status?: ChildAgentActivity['workStatus'];
  fallbackLabel?: string;
  onOpen?: () => void;
};

const childSummaryStatuses = [
  'succeeded',
  'running',
  'planned',
  'failed',
  'cancelled',
  'outcome_unknown',
  undefined,
] as const;

export function formatChildAgentNames(names: readonly string[], language: Language) {
  return names.join(translate(language, 'activity', 'agentListSeparator'));
}

function creationNames(creations: readonly Creation[], separator: string) {
  return creations.map(({ key, name }, index) => (
    <Fragment key={key}>
      {index > 0 && separator}
      <span className="tool-agent-name">{name}</span>
    </Fragment>
  ));
}

function childWorkLabel({ status, fallbackLabel }: Pick<Creation, 'status' | 'fallbackLabel'>) {
  return status ? childAgentStatusLabels[status] : (fallbackLabel ?? childAgentCreatedLabel());
}

export function ChildAgentStatusButton({
  child,
  receiptLabel,
}: {
  child: Omit<Creation, 'key'>;
  receiptLabel?: string;
}) {
  const uiText = useTranslation('activity');

  const workLabel = childWorkLabel(child);
  const label = receiptLabel
    ? child.status === 'succeeded'
      ? receiptLabel
      : `${workLabel} · ${receiptLabel}`
    : workLabel;
  return (
    <NativeButton
      type="button"
      className="conversation-trace-trigger child-agent-creation-link"
      aria-label={uiText('subagentDetails', [child.name])}
      aria-description={label}
      title={child.name}
      disabled={!child.onOpen}
      onClick={child.onOpen}
    >
      <TraceLine
        className="tool-activity-summary child-agent-creation-line"
        status={
          child.status === 'failed' || child.status === 'outcome_unknown' ? 'error' : undefined
        }
      >
        <TraceIcon>
          <ChildAgentIcon identity={child.identity} />
        </TraceIcon>
        <TraceTitle className="tool-agent-name">{child.name}</TraceTitle>
        <span aria-hidden="true">·</span>
        <TraceDescription className="tool-agent-operation">{label}</TraceDescription>
      </TraceLine>
    </NativeButton>
  );
}

export function ChildAgentCreationLine({
  creations,
  group,
  expanded = false,
  onToggle,
  restoredExpanded,
  renderDetails,
}: {
  creations: readonly Creation[];
  group?: { count: number; created: number; pending: boolean; creationsSettled: boolean };
  expanded?: boolean;
  onToggle?: (open: boolean) => void;
  restoredExpanded?: boolean;
  renderDetails?: () => ReactNode;
}) {
  const uiText = useTranslation('activity');

  const language = useLanguage();
  const single = !group && creations.length === 1 ? creations[0] : undefined;
  const singleAppearance = useChildAgentAppearance(single?.identity);
  if (!group && creations.length === 0) return null;
  if (single)
    return (
      <article
        className="message tool-activity child-agent-activity"
        aria-label={`${single.name} · ${childWorkLabel(single)}`}
        data-child-color={singleAppearance?.color}
        data-dispatch-id={single.dispatchId}
      >
        <ChildAgentStatusButton child={single} />
      </article>
    );
  const created = !group || (!group.pending && group.created === group.count);
  const allNamed = creations.length === (group?.count ?? creations.length);
  const byStatus = new Map<(typeof childSummaryStatuses)[number], Creation[]>();
  for (const child of creations) {
    const { status } = child;
    const summaryStatus = status === 'dispatching' ? 'running' : status;
    const children = byStatus.get(summaryStatus);
    if (children) children.push(child);
    else byStatus.set(summaryStatus, [child]);
  }
  const allSettled =
    (!group || group.creationsSettled) &&
    !byStatus.has('running') &&
    !byStatus.has('planned') &&
    !byStatus.has(undefined) &&
    creations.length > 0 &&
    creations.length === (group?.created ?? creations.length);
  const creationLabel = group?.pending
    ? uiText('creatingSubagents', [group.count])
    : !created
      ? uiText('createSubagent')
      : group && !allNamed
        ? uiText('subagentsCreated', [group.count])
        : childAgentCreatedLabel();
  const showStatuses =
    allSettled ||
    byStatus.has('running') ||
    byStatus.has('planned') ||
    byStatus.has('outcome_unknown') ||
    byStatus.has('failed') ||
    byStatus.has('cancelled');
  const summaries = showStatuses
    ? childSummaryStatuses.flatMap((status) => {
        const children = byStatus.get(status);
        return children
          ? [
              {
                children,
                label: status ? childAgentStatusLabels[status] : creationLabel,
                key: status ?? 'created',
              },
            ]
          : [];
      })
    : [{ children: creations, label: creationLabel, key: 'created' }];
  const groupLabel = creations.length
    ? summaries
        .map(
          ({ children, label }) =>
            `${formatChildAgentNames(
              children.map(({ name }) => name),
              language,
            )} ${label}`,
        )
        .join(' · ')
    : creationLabel;
  return (
    <ChildAgentOperationGroup
      label={groupLabel}
      ariaLabel={created ? uiText('createdSubagents') : uiText('createSubagent')}
      pending={group?.pending}
      expanded={expanded}
      onToggle={onToggle}
      restoredExpanded={restoredExpanded}
      renderDetails={renderDetails}
      identities={creations.flatMap(({ identity }) => (identity ? [identity] : []))}
    >
      {creations.length
        ? summaries.map(({ children, label, key }, index) => (
            <Fragment key={key}>
              {index > 0 && ' · '}
              {creationNames(children, uiText('agentListSeparator'))}{' '}
              <TraceDescription>{label}</TraceDescription>
            </Fragment>
          ))
        : creationLabel}
    </ChildAgentOperationGroup>
  );
}

export function ChildAgentOperationGroup({
  label,
  ariaLabel = label,
  pending,
  expanded = false,
  onToggle,
  restoredExpanded,
  renderDetails,
  identities = [],
  children = label,
}: {
  label: string;
  ariaLabel?: string;
  pending?: boolean;
  expanded?: boolean;
  onToggle?: (open: boolean) => void;
  restoredExpanded?: boolean;
  renderDetails?: () => ReactNode;
  identities?: readonly string[];
  children?: ReactNode;
}) {
  const panelId = useId();
  return (
    <TraceCollapsible asChild open={expanded} onOpenChange={onToggle}>
      <article
        className="message tool-activity child-agent-activity child-agent-creation-group conversation-trace"
        aria-label={ariaLabel}
        data-restored-expanded={restoredExpanded || undefined}
      >
        <NativeButton
          type="button"
          className="conversation-trace-trigger"
          aria-label={label}
          aria-expanded={expanded}
          aria-controls={panelId}
          title={label}
          onClick={() => onToggle?.(!expanded)}
        >
          <TraceLine
            className="conversation-trace-line child-agent-creation-line"
            data-grouped
            status={pending ? 'running' : undefined}
          >
            {identities.length ? (
              <span className="child-agent-creation-icons" aria-hidden="true">
                {Array.from(new Set(identities), (identity) => (
                  <ChildAgentIcon key={identity} identity={identity} />
                ))}
              </span>
            ) : (
              <TraceIcon>
                <ChildAgentIcon />
              </TraceIcon>
            )}
            <TraceTitle>{children}</TraceTitle>
            <TraceIcon className="conversation-trace-chevron">
              <HugeiconsIcon icon={ArrowDown01Icon} />
            </TraceIcon>
          </TraceLine>
        </NativeButton>
        {renderDetails && (
          <DeferredProcessContent
            trace
            id={panelId}
            open={expanded}
            render={() => (
              <Trace className="conversation-trace-steps" data-grouped>
                {renderDetails()}
              </Trace>
            )}
          />
        )}
      </article>
    </TraceCollapsible>
  );
}
