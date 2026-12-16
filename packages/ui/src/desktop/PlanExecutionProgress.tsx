import {
  ArrowRight01Icon,
  BulbIcon,
  CheckmarkCircle02Icon,
  CircleDotIcon,
  CircleIcon,
  Route01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useId, useState } from 'react';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from './components/shadcn/trace';
import * as HistoryTrace from './components/ui/trace';
import { displayText, useTranslation } from './i18n';
import { Button } from './ui';

export type PlanExecutionSnapshot = {
  title: string;
  version: number;
  reviewExecutionId: string;
  steps: readonly {
    id: string;
    title: string;
    status: 'pending' | 'running' | 'completed' | 'failed' | 'blocked' | 'compensated';
  }[];
};
export type PlanExecutionOutcome = 'completed' | 'failed' | 'cancelled' | 'aborted';

const stepLabels = {
  get pending() {
    return displayText('activity', 'notStarted');
  },
  get running() {
    return displayText('activity', 'inProgress');
  },
  get completed() {
    return displayText('activity', 'completed');
  },
  get failed() {
    return displayText('activity', 'failed');
  },
  get blocked() {
    return displayText('activity', 'blocked');
  },
  get compensated() {
    return displayText('activity', 'compensated');
  },
} satisfies Record<PlanExecutionSnapshot['steps'][number]['status'], string>;

const stepIcons: Partial<
  Record<PlanExecutionSnapshot['steps'][number]['status'], typeof CheckmarkCircle02Icon>
> = {
  pending: CircleIcon,
  running: CircleDotIcon,
  completed: CheckmarkCircle02Icon,
};

const outcomeLabels = {
  get completed() {
    return displayText('activity', 'completed');
  },
  get failed() {
    return displayText('activity', 'turnEndedUnexpectedly');
  },
  get cancelled() {
    return displayText('activity', 'turnStopped');
  },
  get aborted() {
    return displayText('activity', 'planExecutionProgressTurnInterrupted');
  },
} satisfies Record<PlanExecutionOutcome, string>;

function HistorySteps({ steps }: { steps: PlanExecutionSnapshot['steps'] }) {
  const uiText = useTranslation('activity');

  return (
    <ol className="native-plan-steps" aria-label={uiText('planSteps')}>
      {steps.map(({ id, title, status }, index) => {
        const icon = stepIcons[status];
        const label = stepLabels[status];
        return (
          <HistoryTrace.TraceLine
            key={id}
            asChild
            status={status === 'failed' ? 'error' : status === 'pending' ? status : undefined}
            className="text-foreground data-[status=pending]:text-muted-foreground"
          >
            <li data-plan-step-status={status}>
              <span className="native-plan-step-number" aria-hidden="true">
                {index + 1}.
              </span>
              <HistoryTrace.TraceTitle className="native-plan-step-title">
                {title}
              </HistoryTrace.TraceTitle>
              {icon ? (
                <span className="native-plan-step-icon" title={label}>
                  <HistoryTrace.TraceIcon>
                    <HugeiconsIcon icon={icon} aria-hidden="true" />
                  </HistoryTrace.TraceIcon>
                  <span className="sr-only">{label}</span>
                </span>
              ) : (
                <HistoryTrace.TraceDescription className="native-plan-step-status">
                  {label}
                </HistoryTrace.TraceDescription>
              )}
            </li>
          </HistoryTrace.TraceLine>
        );
      })}
    </ol>
  );
}

export function PlanExecutionProgress({
  plan,
  stale,
  outcome,
  open,
  onOpenChange,
}: {
  plan: PlanExecutionSnapshot;
  stale: boolean;
  outcome?: PlanExecutionOutcome;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const uiText = useTranslation('activity');

  const done = plan.steps.filter((step) => step.status === 'completed').length;
  const current =
    plan.steps.find((step) => step.status === 'running') ??
    plan.steps.find((step) => step.status === 'blocked' || step.status === 'failed') ??
    plan.steps.find((step) => step.status === 'pending' || step.status === 'compensated');
  const turnStatus = outcome
    ? `${outcomeLabels[outcome]}${stale ? uiText('stepsUnverified') : ''}`
    : stale
      ? uiText('statusUnverified')
      : undefined;
  const status = turnStatus ?? (current && stepLabels[current.status]);
  const completed = outcome === 'completed';
  const count = `${done}/${plan.steps.length}`;
  const detail = !turnStatus && current ? `${status} · ${current.title}` : status;
  const progressLabel = completed
    ? `${count}，${turnStatus}`
    : detail
      ? uiText('planExecutionProgressCompleted', [count, detail])
      : uiText('planExecutionProgressCompletedWithDetails', [count]);
  return (
    <section className="background-execution-group" aria-label={uiText('plan')}>
      <h3>{uiText('plan')}</h3>
      <Trace>
        <TraceCollapsible open={open} onOpenChange={onOpenChange}>
          <TraceCollapsibleTrigger
            title={plan.title}
            aria-label={uiText('planExecutionProgressPlanSteps', [
              open ? uiText('collapse') : uiText('expand'),
              plan.title,
              progressLabel,
            ])}
          >
            <TraceLine>
              <TraceIcon>
                <HugeiconsIcon icon={Route01Icon} />
              </TraceIcon>
              <TraceTitle>{plan.title}</TraceTitle>
              <TraceDescription>
                {count}
                {completed && ` ${outcomeLabels.completed}`}
              </TraceDescription>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <Trace role="list" aria-label={uiText('planSteps')}>
              {plan.steps.map(({ id, title, status }) => {
                const unconfirmed = status === 'running' && outcome !== undefined;
                const icon = unconfirmed ? undefined : stepIcons[status];
                const label = unconfirmed ? uiText('unverified') : stepLabels[status];
                const traceStatus =
                  status === 'failed'
                    ? 'error'
                    : status === 'pending' || (status === 'running' && !unconfirmed && !stale)
                      ? status
                      : undefined;
                return (
                  <TraceLine
                    key={id}
                    role="listitem"
                    status={traceStatus}
                    data-plan-step-status={status}
                  >
                    {icon && (
                      <TraceIcon title={label}>
                        <HugeiconsIcon icon={icon} aria-hidden="true" />
                      </TraceIcon>
                    )}
                    <TraceTitle title={title}>{title}</TraceTitle>
                    {icon ? (
                      <span className="sr-only">{label}</span>
                    ) : (
                      <TraceDescription>{label}</TraceDescription>
                    )}
                  </TraceLine>
                );
              })}
            </Trace>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    </section>
  );
}

export function PlanExecutionHistory<T extends PlanExecutionSnapshot>({
  plans,
  onLocate,
}: {
  plans: readonly T[];
  onLocate: (plan: T) => void;
}) {
  const uiText = useTranslation('activity');

  const [open, setOpen] = useState(false);
  const stepsId = useId();
  return (
    <div className="native-plan-history">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        aria-expanded={open}
        aria-controls={stepsId}
        onClick={() => setOpen(!open)}
      >
        <HugeiconsIcon icon={BulbIcon} aria-hidden="true" />
        {open ? uiText('collapseSteps') : uiText('viewSteps')}
      </Button>
      <div id={stepsId} hidden={!open}>
        {open &&
          plans.map((plan) => (
            <section className="native-plan-history-version" key={plan.reviewExecutionId}>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="native-plan-history-title"
                onClick={() => onLocate(plan)}
              >
                <span>{plan.title}</span>
                <span className="native-plan-progress-count">
                  {uiText('no')}
                  {plan.version} {uiText('version')}
                </span>
                <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" />
              </Button>
              <HistorySteps steps={plan.steps} />
            </section>
          ))}
      </div>
    </div>
  );
}
