import { ArrowDown01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { translate } from '@kite-ai/i18n';
import {
  Fragment,
  type ReactElement,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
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
import { ToolGlyphIcon, ToolMessageIcon } from './ToolMessageIcon';
import { isToolMoving, latestRunningTraceTool } from './tool-activity-labels';
import type { Message } from './types';

type Creation = {
  key: string;
  dispatchId?: string;
  identity?: string;
  iconSlot?: number;
  identityPending?: boolean;
  name: string;
  status?: ChildAgentActivity['workStatus'];
  executionUnconfirmed?: boolean;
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

// Keep the existing 35% limit, but only mount whole 14px avatars with 4px between them.
function visibleIconCount(width: number, total: number) {
  const available = Math.floor(width * 0.35);
  if (total * 18 - 4 <= available) return total;
  const counterWidth = 22 + Math.max(0, String(total).length - 2) * 7;
  return Math.max(0, Math.floor((available - counterWidth) / 18));
}

export function ChildAgentIconStrip({ children }: { children: ReactElement[] }) {
  const strip = useRef<HTMLSpanElement>(null);
  const total = children.length;
  const [visible, setVisible] = useState(total);
  useLayoutEffect(() => {
    // The line spans the button. Its size is independent of the avatar count.
    const line = strip.current?.parentElement;
    if (!line) return;
    const update = (width: number) => setVisible(width ? visibleIconCount(width, total) : total);
    update(line.getBoundingClientRect().width);
    const Observer = line.ownerDocument.defaultView?.ResizeObserver;
    if (!Observer) return;
    const observer = new Observer(([entry]) => {
      if (entry) update(entry.contentRect.width);
    });
    observer.observe(line);
    return () => observer.disconnect();
  }, [total]);
  return (
    <span ref={strip} className="child-agent-creation-icons" aria-hidden="true">
      {children.slice(0, visible)}
      {visible < total && <span className="child-agent-icon-count">+{total - visible}</span>}
    </span>
  );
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
  moving = false,
}: {
  child: Omit<Creation, 'key'>;
  receiptLabel?: string;
  moving?: boolean;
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
          {child.identity ? (
            <ChildAgentIcon identity={child.identity} iconSlot={child.iconSlot} moving={moving} />
          ) : child.identityPending ? null : (
            <ToolGlyphIcon kind="agent" moving={moving} />
          )}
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
  motionPaused = false,
  expanded = false,
  onToggle,
  restoredExpanded,
  renderDetails,
}: {
  creations: readonly Creation[];
  motionPaused?: boolean;
  group?: {
    count: number;
    created: number;
    pending: boolean;
    creationsSettled: boolean;
    members?: readonly Message[];
  };
  expanded?: boolean;
  onToggle?: (open: boolean) => void;
  restoredExpanded?: boolean;
  renderDetails?: () => ReactNode;
}) {
  const uiText = useTranslation('activity');

  const language = useLanguage();
  const single = !group && creations.length === 1 ? creations[0] : undefined;
  const singleAppearance = useChildAgentAppearance(single?.identity, single?.iconSlot);
  if (!group && creations.length === 0) return null;
  // The spawn receipt can be settled while its child is still working.
  const working = ({ status, executionUnconfirmed }: Creation) =>
    !motionPaused && !executionUnconfirmed && (status === 'running' || status === 'dispatching');
  if (single)
    return (
      <article
        className="message tool-activity child-agent-activity"
        aria-label={`${single.name} · ${childWorkLabel(single)}`}
        data-child-color={singleAppearance?.color}
        data-dispatch-id={single.dispatchId}
      >
        <ChildAgentStatusButton child={single} moving={working(single)} />
      </article>
    );
  const identities = creations.flatMap(({ identity }) => (identity ? [identity] : []));
  const active = creations.filter(working);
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
      identities={identities}
      iconSlots={
        new Map(
          creations.flatMap(({ identity, iconSlot }) =>
            identity && iconSlot !== undefined ? [[identity, iconSlot] as const] : [],
          ),
        )
      }
      movingIdentities={new Set(active.flatMap(({ identity }) => (identity ? [identity] : [])))}
      fallbackMoving={
        active.length > 0 ||
        !!(!motionPaused && group?.pending && group.members?.some(isToolMoving))
      }
      expanded={expanded}
      onToggle={onToggle}
      restoredExpanded={restoredExpanded}
      renderDetails={renderDetails}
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
  members,
  iconSlots,
  movingIdentities,
  fallbackMoving = false,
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
  iconSlots?: ReadonlyMap<string, number>;
  members?: readonly Message[];
  movingIdentities?: ReadonlySet<string>;
  fallbackMoving?: boolean;
  children?: ReactNode;
}) {
  const panelId = useId();
  const activeTool = pending && members && latestRunningTraceTool(members);
  const showIdentities = !activeTool && identities.length > 0;
  const tool = activeTool || members?.[0];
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
            {showIdentities ? (
              <ChildAgentIconStrip>
                {Array.from(new Set(identities), (identity) => (
                  <ChildAgentIcon
                    key={identity}
                    identity={identity}
                    iconSlot={iconSlots?.get(identity)}
                    moving={movingIdentities?.has(identity)}
                  />
                ))}
              </ChildAgentIconStrip>
            ) : (
              <TraceIcon>
                {tool ? (
                  <ToolMessageIcon message={tool} moving={!!activeTool} />
                ) : (
                  <ToolGlyphIcon kind="agent" moving={fallbackMoving} />
                )}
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
