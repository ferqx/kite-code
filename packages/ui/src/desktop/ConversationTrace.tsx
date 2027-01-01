import { ArrowDown01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  type AnimationEvent,
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from 'react';
import { computerDeliveryLabel } from './ComputerToolStep';
import { NativeButton } from './components/ui/button';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from './components/ui/trace';
import { SettledMessageView } from './conversation/SettledMessageView';
import { DeferredProcessContent } from './DeferredProcessContent';
import { displayText, useTranslation } from './i18n';
import { completedToolSummary } from './ToolActivity';
import { ToolGlyphIcon, ToolMessageIcon } from './ToolMessageIcon';
import { approvalLabel, executionResult, isToolMoving } from './tool-activity-labels';
import { canDisplayToolOutcome } from './tool-receipt-display';
import type { Message } from './types';

export { isComputerStep } from './ComputerToolStep';

export const traceKey = (boundary: Message) =>
  `trace-after:${boundary.presentationKey ?? boundary.id}`;

const standaloneTools = new Set(['task', 'spawn_agent', 'request_plan_review']);

export const isPlanReviewDocument = (message: Message) =>
  message.role === 'tool' &&
  message.toolName === 'planning.review' &&
  (message.presentation === 'standalone' || message.status === 'completed');

export const isStandaloneTraceTool = (message: Message) =>
  message.role === 'tool' &&
  (message.presentation === 'standalone' ||
    (message.toolName === 'computer_execute' &&
      (message.status === 'unknown' || message.status === 'failed')) ||
    isPlanReviewDocument(message) ||
    isImageViewTool(message) ||
    isImageGenerationTool(message) ||
    standaloneTools.has(message.toolName ?? ''));

export const isImageViewTool = (message: Message) =>
  message.role === 'tool' && message.toolName === 'view_images';

export const isImageGenerationTool = (message: Message) =>
  message.role === 'tool' && message.toolName === 'generate_image';

// A known app identifies the trace, not the result renderer. Denied and
// uncertain operations keep their original receipt UI inside the same trace.
export function isComputerTraceStep(message: Message | undefined) {
  return !!(message?.role === 'tool' && message.toolName === 'computer_execute' && message.target);
}

export function withComputerReadback(step: Message, turn: readonly Message[] | undefined): Message {
  const original = step.computerAction?.windowReceipt;
  if (
    !original ||
    !(
      (step.status === 'unknown' && original.kind === 'unknown') ||
      (step.status === 'completed' && original.kind === 'delivered')
    ) ||
    !step.turnId ||
    !isComputerTraceStep(step) ||
    !step.settled ||
    !canDisplayToolOutcome(step) ||
    step.dispatchCommitted === false ||
    step.computerAction?.kind !== 'click' ||
    !/^[a-f0-9]{64}$/.test(original.identity) ||
    !/^\d+$/.test(original.sequence)
  )
    return step;
  const checked = turn?.some((later) => {
    const read = later.computerAction?.windowReceipt;
    return (
      later.id !== step.id &&
      isComputerTraceStep(later) &&
      later.turnId === step.turnId &&
      later.target === step.target &&
      later.settled &&
      canDisplayToolOutcome(later) &&
      later.status === 'completed' &&
      later.dispatchCommitted !== false &&
      later.computerAction?.kind === 'snapshot' &&
      read?.kind === 'read' &&
      read.identity === original.identity &&
      read.clock === original.clock &&
      /^\d+$/.test(read.sequence) &&
      BigInt(read.sequence) > BigInt(original.sequence)
    );
  });
  return checked ? { ...step, computerRechecked: true } : step;
}

export function computerTraceIssue(steps: readonly Message[]) {
  let delivered: string | undefined;
  for (let index = steps.length - 1; index >= 0; index--) {
    const step = steps[index]!;
    if (!isComputerTraceStep(step) || !step.settled || !canDisplayToolOutcome(step)) continue;
    if (step.approval?.state === 'rejected' || step.approval?.state === 'cancelled')
      return approvalLabel(step);
    if (step.status === 'completed') {
      delivered ??= computerDeliveryLabel(step);
      continue;
    }
    const outcome = executionResult(step, false);
    // An earlier failed lookup does not describe a later delivered action.
    // Keep both facts in the group and the original failure in the timeline.
    if (outcome.kind !== 'hidden' && step.status === 'failed' && delivered)
      return [displayText('activity', 'partiallyFailed'), delivered].join(' · ');
    if (outcome.kind !== 'hidden')
      return step.computerRechecked && step.status === 'unknown'
        ? [outcome.label, displayText('activity', 'computerWindowRechecked')].join(' · ')
        : outcome.label;
  }
  return delivered;
}

export const isConversationTraceStep = (message: Message) =>
  message.role === 'thinking' || (message.role === 'tool' && !isStandaloneTraceTool(message));

export function traceInteraction(steps: readonly Message[]) {
  let answer: Message | undefined;
  let approval: Message | undefined;
  let submitted: Message | undefined;
  let loginRequired: Message | undefined;
  let loginApproval: Message | undefined;
  let loginPreparing: Message | undefined;
  let loginRunning: Message | undefined;
  for (const step of steps) {
    if (step.role !== 'tool' || step.settled || step.executionUnconfirmed) continue;
    if (step.mcpLogin === 'required') loginRequired ??= step;
    if (step.mcpLogin === 'approval') loginApproval ??= step;
    if (step.mcpLogin === 'preparing') loginPreparing ??= step;
    if (step.mcpLogin === 'authorizing') loginRunning ??= step;
    if (step.questionState === 'pending') answer ??= step;
    if (step.approval?.state === 'awaiting_user' && step.dispatchCommitted !== true)
      approval ??= step;
    if (step.questionState === 'submitted' || step.approval?.state === 'submitted')
      submitted ??= step;
  }
  const loginTool = loginRequired ?? loginApproval ?? loginRunning ?? loginPreparing;
  const tool = answer ?? approval ?? loginTool ?? submitted;
  if (!tool) return;
  if (loginTool) {
    const login = loginRequired
      ? displayText('activity', 'waitingForSignIn')
      : loginApproval
        ? displayText('activity', 'awaitingAuthorization')
        : loginRunning
          ? displayText('activity', 'authorizing')
          : displayText('activity', 'preparingSignIn');
    if (answer) return { tool, title: displayText('activity', 'awaitingAnswer', [login]) };
    if (approval) return { tool, title: displayText('activity', 'awaitingApproval', [login]) };
    return { tool, title: login };
  }
  if (answer && approval)
    return { tool, title: displayText('activity', 'awaitingAnswerAndApproval') };
  if (answer) return { tool, title: displayText('activity', 'conversationTraceAwaitingAnswer') };
  if (approval)
    return { tool, title: displayText('activity', 'conversationTraceAwaitingApproval') };
  return { tool, title: displayText('activity', 'submittedAwaitingConfirmation') };
}

export function traceInteractionTitle(steps: readonly Message[]) {
  return traceInteraction(steps)?.title;
}

function ThoughtIcon({ active }: { active: boolean }) {
  const star = useRef<SVGPathElement>(null);
  useLayoutEffect(() => {
    const path = star.current;
    if (!path?.animate) return;
    // Keep the turn until we can sample its last visible pose before paint.
    if (active) {
      path.setAttribute('data-turning', '');
      return;
    }
    if (!path.hasAttribute('data-turning')) return;
    const { rotate, scale } = getComputedStyle(path);
    path.removeAttribute('data-turning');
    if (rotate === 'none') return;
    const rest = Number.parseFloat(rotate) < 45 ? '0deg' : '90deg';
    const settle = path.animate(
      [
        { rotate, scale },
        { rotate: rest, scale: 1 },
      ],
      { duration: 280, easing: 'ease-in-out' },
    );
    return () => settle.cancel();
  }, [active]);
  return (
    <svg
      className={active ? 'trace-thought conversation-trace-progress' : 'trace-thought'}
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        ref={star}
        className="conversation-trace-star"
        d="M12 3.3Q12.45 3.3 12.65 4.05Q14.15 9.85 19.95 11.35Q20.7 11.55 20.7 12Q20.7 12.45 19.95 12.65Q14.15 14.15 12.65 19.95Q12.45 20.7 12 20.7Q11.55 20.7 11.35 19.95Q9.85 14.15 4.05 12.65Q3.3 12.45 3.3 12Q3.3 11.55 4.05 11.35Q9.85 9.85 11.35 4.05Q11.55 3.3 12 3.3Z"
      />
      <path
        className="conversation-trace-spark"
        d="M21 0Q21.51 2.49 24 3Q21.51 3.51 21 6Q20.49 3.51 18 3Q20.49 2.49 21 0Z"
      />
      <path className="conversation-trace-dot" d="M3 19.45L4.55 21 3 22.55 1.45 21Z" />
    </svg>
  );
}

/** A closed trace owns only its summary. Each opened step keeps its own identity. */
export function ConversationTrace({
  steps,
  id,
  label,
  target,
  browserSummary,
  groupSingleStep,
  iconAction,
  headingTool,
  chainActive,
  running,
  showProgress,
  activeReasoning,
  interactionTitle,
  statusDescription,
  summarizeTools,
  notice,
  processOpen,
  expanded,
  restoredExpanded,
  onToggle,
  renderTool,
  renderReasoning,
  renderReasoningPreview,
  readReasoningFacts,
}: {
  steps: readonly Message[];
  id: string;
  label: string;
  target?: string;
  browserSummary?: boolean;
  groupSingleStep?: boolean;
  iconAction?: ReactNode;
  headingTool?: Message;
  chainActive?: boolean;
  running: boolean;
  showProgress: boolean;
  activeReasoning?: Message;
  interactionTitle?: string;
  statusDescription?: string;
  summarizeTools: boolean;
  notice?: ReactNode;
  processOpen: boolean;
  expanded: Readonly<Record<string, boolean>>;
  restoredExpanded: ReadonlySet<string>;
  onToggle: (id: string, open: boolean) => void;
  renderTool: (message: Message, parentOpen: boolean, summaryTitle?: string) => ReactNode;
  renderReasoningPreview?: (message: Message) => ReactNode;
  renderReasoning?: (message: Message, open: boolean) => ReactNode;
  readReasoningFacts?: (message: Message) => readonly unknown[];
}) {
  const uiText = useTranslation('activity');

  const first = steps[0];
  // Late reads can temporarily hide a step. Once this segment has a group
  // disclosure it owns that disclosure until the segment itself is retired.
  const committedGroup = useRef(false);
  const grouped =
    !!groupSingleStep || steps.length > 1 || committedGroup.current || isComputerTraceStep(first);
  useLayoutEffect(() => {
    if (steps.length > 1) committedGroup.current = true;
  }, [steps.length]);
  const singleTool = !grouped && first?.role === 'tool' ? first : undefined;
  const completedTitle =
    summarizeTools && singleTool ? completedToolSummary(singleTool) : undefined;
  const firstTool = steps.find((step) => step.role === 'tool');
  const summaryTool = headingTool ?? firstTool;
  const thinkingNow = !!activeReasoning && !headingTool && !interactionTitle;
  // Start each thought at rest. Newly revealed copies join the same phase
  // without restarting the independent sweep across the trace title.
  const thoughtStart = useRef<Animation['startTime']>(null);
  useLayoutEffect(() => {
    if (!activeReasoning || !showProgress) thoughtStart.current = null;
  }, [activeReasoning, showProgress]);
  function alignTraceAnimation({ animationName, target }: AnimationEvent) {
    const isStar = animationName.startsWith('conversation-trace-');
    if (!isStar && animationName !== 'trace-plugin-pulse') return;
    if (!(target instanceof Element)) return;
    for (const animation of target.getAnimations()) {
      if (!('animationName' in animation) || animation.animationName !== animationName) continue;
      if (!isStar) animation.startTime = 0;
      else if (thoughtStart.current === null) thoughtStart.current = animation.startTime;
      else if (animation.playState === 'running') animation.startTime = thoughtStart.current;
    }
  }
  const panelId = useId();
  const firstKey = first?.presentationKey ?? first?.id;
  // A running singleton can acquire a group disclosure while its details are
  // being read. Keep that first step mounted until the reader closes the group.
  const firstDetailKey = first?.role === 'tool' ? `activity:${firstKey}` : firstKey;
  const open =
    (expanded[id] ?? (grouped && firstDetailKey ? expanded[firstDetailKey] : undefined)) === true;
  const showSteps = !grouped || open;
  const detailsOpen = processOpen && showSteps;
  // Older singleton layouts could save only their outer disclosure.
  useEffect(() => {
    if (grouped || !open || !firstKey) return;
    const detailKey = first?.role === 'tool' ? `activity:${firstKey}` : firstKey;
    if (expanded[detailKey] === undefined) onToggle(detailKey, true);
  }, [grouped, open, firstKey, first?.role, expanded, onToggle]);
  if (!first) return null;
  const summaryPreview =
    grouped && firstTool && thinkingNow && processOpen
      ? renderReasoningPreview?.(activeReasoning)
      : undefined;
  const summary = (
    <TraceLine
      className="conversation-trace-line"
      data-reasoning={!firstTool || thinkingNow || undefined}
      status={running ? 'running' : undefined}
    >
      {!iconAction && (
        <TraceIcon>
          {thinkingNow || !summaryTool ? (
            <ThoughtIcon active={thinkingNow && showProgress} />
          ) : browserSummary && !headingTool ? (
            <ToolGlyphIcon kind="browser" moving={false} />
          ) : (
            <ToolMessageIcon
              message={summaryTool}
              moving={running && showProgress && isToolMoving(summaryTool)}
            />
          )}
        </TraceIcon>
      )}
      <TraceTitle
        title={summaryPreview ? undefined : target ? label + ' ' + target : label}
        aria-live={summaryPreview ? 'off' : 'polite'}
        aria-atomic="true"
      >
        {summaryPreview ?? label}
        {target && (
          <>
            <span className="trace-target-space"> </span>
            {target}
          </>
        )}
      </TraceTitle>
      <TraceIcon className="conversation-trace-chevron">
        <HugeiconsIcon icon={ArrowDown01Icon} />
      </TraceIcon>
    </TraceLine>
  );
  return (
    <TraceCollapsible
      className="conversation-trace"
      data-chain-active={chainActive || undefined}
      onAnimationStartCapture={chainActive ? alignTraceAnimation : undefined}
      data-restored-expanded={restoredExpanded.has(id) || undefined}
      open={showSteps}
      onOpenChange={(next) => onToggle(id, next)}
    >
      {grouped && iconAction}
      {grouped && (
        <NativeButton
          type="button"
          className="conversation-trace-trigger"
          aria-controls={panelId}
          aria-expanded={open}
          aria-description={statusDescription ?? (showProgress ? uiText('inProgress') : undefined)}
          onClick={() => onToggle(id, !open)}
        >
          {summary}
        </NativeButton>
      )}
      {grouped && notice}
      <DeferredProcessContent
        trace
        id={panelId}
        data-direct-step={!grouped || undefined}
        open={grouped ? open : 'inline'}
        render={() => (
          <Trace
            className={grouped ? 'conversation-trace-steps' : undefined}
            data-direct-trace-tool={!!singleTool || undefined}
            data-grouped={grouped || undefined}
          >
            {steps.map((step) => {
              const stepKey = step.presentationKey ?? step.id;
              if (step.role === 'tool')
                return (
                  <Fragment key={stepKey}>
                    {renderTool(
                      step,
                      detailsOpen,
                      grouped ? undefined : (interactionTitle ?? completedTitle),
                    )}
                  </Fragment>
                );
              const canRead = !!step.reasoningSource && !!renderReasoning;
              const reasoningPanelId = `${panelId}-${encodeURIComponent(stepKey)}`;
              const stepOpen = expanded[stepKey];
              const reasoningOpen = canRead && (stepOpen ?? (!grouped && open));
              const thinking = step === activeReasoning;
              const heading = (
                <TraceLine
                  className="conversation-trace-line"
                  data-reasoning
                  status={thinking ? 'running' : undefined}
                >
                  <TraceIcon>
                    <ThoughtIcon active={thinking && showProgress} />
                  </TraceIcon>
                  <TraceTitle aria-live={grouped ? undefined : 'polite'}>
                    {thinking ? uiText('thinking') : uiText('thought')}
                  </TraceTitle>
                  {canRead && (
                    <TraceIcon className="conversation-trace-chevron">
                      <HugeiconsIcon icon={ArrowDown01Icon} />
                    </TraceIcon>
                  )}
                </TraceLine>
              );
              const renderStep = () => (
                <TraceCollapsible
                  key={stepKey}
                  className="conversation-reasoning"
                  data-disclosure-id={stepKey}
                  data-restored-expanded={
                    restoredExpanded.has(stepKey) ||
                    (!grouped && stepOpen === undefined && restoredExpanded.has(id)) ||
                    undefined
                  }
                  open={reasoningOpen}
                  onOpenChange={(next) => {
                    onToggle(stepKey, next);
                    // Keep visible reasoning readable when a tool joins the segment.
                    if (!grouped) onToggle(id, next);
                  }}
                >
                  {canRead ? (
                    <TraceCollapsibleTrigger asChild aria-controls={reasoningPanelId}>
                      <NativeButton type="button" className="conversation-trace-trigger">
                        {heading}
                      </NativeButton>
                    </TraceCollapsibleTrigger>
                  ) : (
                    heading
                  )}
                  {canRead && (
                    <DeferredProcessContent
                      trace
                      id={reasoningPanelId}
                      open={reasoningOpen}
                      className="conversation-reasoning-body"
                      render={() => renderReasoning(step, detailsOpen && reasoningOpen)}
                    />
                  )}
                </TraceCollapsible>
              );
              return (
                <SettledMessageView
                  key={stepKey}
                  facts={
                    step.settled && !thinking && readReasoningFacts
                      ? [
                          ...readReasoningFacts(step),
                          grouped,
                          detailsOpen,
                          reasoningOpen,
                          canRead,
                          reasoningPanelId,
                          restoredExpanded.has(stepKey),
                          !grouped && stepOpen === undefined && restoredExpanded.has(id),
                          onToggle,
                        ]
                      : undefined
                  }
                  render={renderStep}
                />
              );
            })}
          </Trace>
        )}
      />
      {!grouped && notice}
    </TraceCollapsible>
  );
}
