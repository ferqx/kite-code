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
  pending: '待开始',
  running: '进行中',
  completed: '已完成',
  failed: '失败',
  blocked: '受阻',
  compensated: '已补偿',
} satisfies Record<PlanExecutionSnapshot['steps'][number]['status'], string>;

const stepIcons: Partial<
  Record<PlanExecutionSnapshot['steps'][number]['status'], typeof CheckmarkCircle02Icon>
> = {
  pending: CircleIcon,
  running: CircleDotIcon,
  completed: CheckmarkCircle02Icon,
};

const outcomeLabels = {
  completed: '已完成',
  failed: '本轮异常结束',
  cancelled: '本轮已停止',
  aborted: '本轮已中断',
} satisfies Record<PlanExecutionOutcome, string>;

function HistorySteps({ steps }: { steps: PlanExecutionSnapshot['steps'] }) {
  return (
    <ol className="native-plan-steps" aria-label="计划步骤">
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
  const done = plan.steps.filter((step) => step.status === 'completed').length;
  const current =
    plan.steps.find((step) => step.status === 'running') ??
    plan.steps.find((step) => step.status === 'blocked' || step.status === 'failed') ??
    plan.steps.find((step) => step.status === 'pending' || step.status === 'compensated');
  const turnStatus = outcome
    ? `${outcomeLabels[outcome]}${stale ? ' · 步骤待核实' : ''}`
    : stale
      ? '状态待核实'
      : undefined;
  const status = turnStatus ?? (current && stepLabels[current.status]);
  const completed = outcome === 'completed';
  const count = `${done}/${plan.steps.length}`;
  const detail = !turnStatus && current ? `${status} · ${current.title}` : status;
  const progressLabel = completed
    ? `${count}，${turnStatus}`
    : detail
      ? `已完成 ${count}，${detail}`
      : `已完成 ${count}`;
  return (
    <section className="background-execution-group" aria-label="计划">
      <h3>计划</h3>
      <Trace>
        <TraceCollapsible open={open} onOpenChange={onOpenChange}>
          <TraceCollapsibleTrigger
            title={plan.title}
            aria-label={`${open ? '收起' : '展开'}计划步骤：${plan.title}，${progressLabel}`}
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
            <Trace role="list" aria-label="计划步骤">
              {plan.steps.map(({ id, title, status }) => {
                const unconfirmed = status === 'running' && outcome !== undefined;
                const icon = unconfirmed ? undefined : stepIcons[status];
                const label = unconfirmed ? '待核实' : stepLabels[status];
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
        {open ? '收起执行步骤' : '查看执行步骤'}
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
                <span className="native-plan-progress-count">第 {plan.version} 版</span>
                <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" />
              </Button>
              <HistorySteps steps={plan.steps} />
            </section>
          ))}
      </div>
    </div>
  );
}
