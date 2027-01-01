import { Link01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Fragment, type ReactNode, type RefObject, useContext, useMemo, useRef } from 'react';
import { BrowserTaskCard, BrowserTasksContext } from '../BrowserTaskCard';
import {
  ConversationTrace,
  computerTraceIssue,
  isComputerTraceStep,
  isConversationTraceStep,
  isImageGenerationTool,
  isImageViewTool,
  isStandaloneTraceTool,
  traceInteraction,
  traceKey,
  withComputerReadback,
} from '../ConversationTrace';
import { NativeButton } from '../components/ui/button';
import { Collapsible } from '../components/ui/collapsible';
import { DeferredProcessContent } from '../DeferredProcessContent';
import { GeneratedImageSwitcher } from '../GeneratedImageSwitcher';
import { useTranslation } from '../i18n';
import { cn } from '../lib/utils';
import { mcpLoginTraceOutcome } from '../mcp-login-presentation';
import { ToolActivity, ToolRow } from '../ToolActivity';
import {
  browserActivityLabel,
  browserReceiptLabel,
  browserResultUnconfirmed,
  browserStartupFailureDetail,
  completedBrowserTool,
  completedBrowserTrace,
  completedToolSummary,
  computerTargetLabel,
  incompleteBrowserTrace,
  latestRunningTraceTool,
  toolTarget,
  toolTraceLabel,
  toolTraceParts,
  traceActionSummaries,
} from '../tool-activity-labels';
import type { Message } from '../types';
import { HistorySection } from './HistorySection';
import {
  AgentMailNotice,
  AgentResultNotice,
  agentSummaryTurnLabel,
  ChildBatchSummaryNotice,
  ConversationTraceSegment,
  formatTurnElapsed,
  isLiveTurn,
  isOngoingTurn,
  isTurnFailure,
  MessageItem,
  type RetainedEntry,
  RunningTurnStatus,
  runningTurnLabel,
  savedMessageSignature,
  TurnElapsed,
  TurnSummary,
  turnElapsedMilliseconds,
} from './messages';
import { SettledMessageView } from './SettledMessageView';
import { useConversationIndex } from './use-conversation-index';
import { useConversationRows } from './use-conversation-rows';
import type { useConversationState } from './use-conversation-state';

function ResponseStatus({ label }: { label: string }) {
  return (
    <small className="response-status" role="status">
      <span className="inline-block motion-safe:shimmer shimmer-duration-1500">{label}</span>
    </small>
  );
}

function userMessagePopRef(message: Message, lastInput: RefObject<string | undefined>) {
  // Worktree preparation has its own status and omits the delivery label on the local echo.
  const sending =
    message.delivery === 'sending' ||
    (!message.delivery && message.pendingSave && !message.settled);
  if (message.role !== 'user' || !sending) return;
  return (content: HTMLDivElement | null) => {
    // Cached and virtualized rows can reattach while the same send is in flight.
    if (!content || lastInput.current === message.id) return;
    lastInput.current = message.id;
    const view = content.ownerDocument.defaultView;
    if (!content.animate || view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    // Sample shadcn's Pop spring (stiffness 500, damping 34, mass 0.7) every 20 ms.
    content.animate(
      [
        { opacity: 0, transform: 'translateY(6px) scale(0.94)' },
        { opacity: 1, transform: 'none' },
      ],
      {
        id: 'user-message-pop',
        duration: 240,
        easing:
          'linear(0, 0.104, 0.303, 0.503, 0.667, 0.789, 0.873, 0.927, 0.961, 0.98, 0.991, 0.997, 1)',
      },
    );
  };
}

export function useConversationProjection(
  conversationState: ReturnType<typeof useConversationState>,
) {
  const uiText = useTranslation('activity');
  const commonText = useTranslation('common');
  const lastPoppedInput = useRef<string>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: localized summaries expire with the translator.
  const completedToolActions = useMemo(() => traceActionSummaries(), [uiText]);

  const {
    messages,
    childSessionIdsByTaskId,
    onOpenChildSession,
    traceTurns,
    renderMessage,
    turnActivity,
    openingInputIds,
    missingEarlierHistory,
    renderToolActivity,
    expanded,
    restoredExpanded,
    onTraceToggle,
    onOpenAgentResultChild,
    openFile,
    renderMessageContent,
    onToggle,
    writeClipboardText,
    renderMessageAttachments,
    renderMessageActions,
    restore,
    renderTurnDiff,
    renderTurnOutputs,
    windowHistory,
    showAllHistory,
    focusMessage,
    committedOpenTurns,
    deferredTools,
    pendingTraceToolTurns,
    committedTraceProcesses,
    renderReasoning,
    renderReasoningPreview,
    traceContentId,
    renderTurnDetails,
    preserveReadingAnchor,
    jumpToTurnEntry,
    diagnostics,
    historyEntryFacts,
    loading,
    messageSignatures,
    restoredMarkerSignature,
  } = conversationState;

  const structure = useConversationIndex(messages);
  // Titles, controls and readers update through the card's own subscription.
  const browserTurnIds = JSON.stringify(
    [...useContext(BrowserTasksContext)].map(([turnId, page]) => [
      turnId,
      !!page.archived,
      page.route,
    ]),
  );
  const layout = useConversationRows(conversationState, structure, browserTurnIds);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Marker ref contents and the loading-driven restore lifecycle both invalidate the retained projection.
  const projection = useMemo(() => {
    const { children, childTools, groupedTools, timingByTurn, terminalByTurn, toolsByTurn } =
      structure;
    const {
      browserTasks,
      browserOwner,
      structural,
      visible,
      awaitingOpeningTurn,
      inputTurns,
      contiguousInputTurns,
      runningToolTurns,
      thinkingTurns,
      finalReplyByTurn,
      detailedFailureTurns,
      turnsWithOutput,
      assistantTurnCopies,
      entries,
      lastEntryByTurn,
      lastByOwner,
      contiguousOwners,
      chainLinkTargets,
      visibleEntries,
      sharedTurnSummaries,
    } = layout;
    const childWithUniqueSteps = (child: Message): Message => {
      if (child.role !== 'subagent') return child;
      const toolIds = new Set(childTools.get(child.id.slice(9))?.map((tool) => tool.id));
      return {
        ...child,
        steps: child.steps?.filter(
          (step) => !step.toolCallId || !toolIds.has(`tool:${step.toolCallId}`),
        ),
      };
    };
    const childDetail = (child: Message) => {
      if (child.role !== 'subagent' || !child.id.startsWith('subagent:')) return undefined;
      const childSessionId = childSessionIdsByTaskId?.get(child.id.slice('subagent:'.length));
      if (!childSessionId || !onOpenChildSession) return undefined;
      return {
        label: child.title || uiText('subagent'),
        onOpen: () => onOpenChildSession(childSessionId),
      };
    };
    const parentTaskDetail = (message: Message, groupSize: number) => {
      if (message.toolName !== 'task' || groupSize !== 1) return undefined;
      const candidates = children.get(message.id.slice(5));
      return candidates?.length === 1 ? childDetail(candidates[0]!) : undefined;
    };
    const renderGroup = (
      group: Message[],
      placement: 'standalone' | 'process' | 'result' | 'trace' = 'standalone',
      {
        traceSummaryTitle,
        directTraceDetails = false,
        parentDisclosureOpen = true,
        defaultImageOpen,
        showReplyMetadata = true,
        turnDiff,
        turnOutputs,
      }: {
        traceSummaryTitle?: string;
        directTraceDetails?: boolean;
        parentDisclosureOpen?: boolean;
        defaultImageOpen?: boolean;
        showReplyMetadata?: boolean;
        turnDiff?: ReactNode;
        turnOutputs?: ReactNode;
      } = {},
    ) => {
      const message = group[0]!;
      if (structural(message)) return null;
      if (renderMessage)
        return (
          <div key={message.presentationKey ?? message.id} className="message-group">
            <article
              className={`message ${message.role}`}
              aria-label={uiText('conversationProjectionMessages', [message.role])}
            >
              {renderMessage(message)}
              {turnOutputs}
              {turnDiff}
            </article>
          </div>
        );
      if (message.systemKind === 'child_batch_summary' && message.childBatchSummary)
        return (
          <ChildBatchSummaryNotice
            key={message.id}
            messageId={message.id}
            summary={message.childBatchSummary}
            onOpenChild={onOpenAgentResultChild}
          />
        );
      if (message.systemKind === 'agent_result' && message.agentResult)
        return (
          <AgentResultNotice
            key={message.presentationKey ?? message.id}
            messageId={message.id}
            result={message.agentResult}
            opening={traceTurns ? message.agentResultOpening : undefined}
            expanded={!!expanded[message.id]}
            restoredExpanded={restoredExpanded.current.has(message.id)}
            onToggle={(open) => onTraceToggle(message.id, open)}
            onOpenChild={onOpenAgentResultChild}
          />
        );
      if (message.systemKind === 'agent_message' && message.agentMessage)
        return (
          <AgentMailNotice
            key={message.presentationKey ?? message.id}
            message={message}
            mail={message.agentMessage}
            expanded={!!expanded[message.id]}
            restoredExpanded={restoredExpanded.current.has(message.id)}
            onToggle={(open) => onTraceToggle(message.id, open)}
            openFile={openFile}
            renderContent={renderMessageContent}
          />
        );
      // A host-provided group starts with its first tool, before metadata arrives.
      // Its disclosure and DOM survive subsequent receipts and additional tools.
      const inTrace = placement === 'trace';
      const aggregate =
        !inTrace &&
        !(traceTurns && isStandaloneTraceTool(message)) &&
        (group.length > 1 || !!message.presentationGroupId);
      const activityKey = aggregate
        ? `activity-group:${message.presentationGroupId ?? message.presentationKey ?? message.id}`
        : `activity:${message.presentationKey ?? message.id}`;
      const toggle = (open: boolean) => (inTrace ? onTraceToggle : onToggle)(activityKey, open);
      if (message.role === 'tool' && renderToolActivity) {
        const ordinarySettled =
          !loading &&
          group.every(
            (row) =>
              row.role === 'tool' &&
              (row.status === 'completed' || row.status === 'failed') &&
              row.settled &&
              !row.executionUnconfirmed &&
              !row.preparationWorktree &&
              !row.approval &&
              !row.questionState &&
              !row.agentWait &&
              ![
                'task',
                'spawn_agent',
                'follow_up_agent',
                'planning.review',
                'computer_execute',
                'browser_execute',
              ].includes(row.toolName ?? ''),
          );
        const ownedKeys = new Set([
          activityKey,
          ...group.flatMap((row) => {
            const key = row.presentationKey ?? row.id;
            return [key, `activity:${key}`, `activity-group:${row.presentationGroupId ?? key}`];
          }),
        ]);
        const facts =
          ordinarySettled && historyEntryFacts
            ? [
                aggregate,
                inTrace,
                traceSummaryTitle,
                parentDisclosureOpen,
                ...(group.some(isImageViewTool) ? [defaultImageOpen] : []),
                onTraceToggle,
                onToggle,
                ...group.map((row) => savedMessageSignature(messageSignatures.current, row)),
                ...[...ownedKeys].flatMap((key) => [
                  key,
                  expanded[key],
                  restoredExpanded.current.has(key),
                ]),
                ...historyEntryFacts(group),
              ]
            : undefined;
        return (
          <SettledMessageView
            key={activityKey}
            facts={facts}
            render={() =>
              renderToolActivity(group, {
                aggregate,
                expanded: expanded[activityKey],
                inTrace,
                directTraceDetails,
                traceSummaryTitle,
                parentDisclosureOpen,
                defaultImageOpen,
                activityId: activityKey,
                restoredExpanded: restoredExpanded.current,
                expandedItems: expanded,
                onToggle: toggle,
                onToggleItem: inTrace ? onTraceToggle : onToggle,
              })
            }
          />
        );
      }
      const pauseReconnect =
        message.modelReconnectTurnId &&
        !message.settled &&
        (turnActivity?.responsePhase !== 'reconnecting' ||
          turnActivity.turnId !== message.modelReconnectTurnId ||
          turnActivity.status !== 'running' ||
          turnActivity.executionUnconfirmed ||
          turnActivity.unavailable);
      return message.role === 'tool' ? (
        <ToolActivity
          key={activityKey}
          messages={group}
          aggregate={aggregate}
          inTrace={inTrace}
          directTraceDetails={directTraceDetails}
          traceSummaryTitle={traceSummaryTitle}
          parentDisclosureOpen={parentDisclosureOpen}
          defaultImageOpen={defaultImageOpen}
          suppressGenericFailure={
            message.toolName === 'task' &&
            (children.get(message.id.slice(5)) ?? []).some(
              (child) =>
                child.role === 'subagent' &&
                ['failed', 'interrupted', 'cancelled'].includes(child.status ?? '') &&
                !!child.text?.trim(),
            )
          }
          expanded={expanded[activityKey]}
          activityId={activityKey}
          restoredExpanded={restoredExpanded.current}
          expandedItems={expanded}
          onToggleItem={onToggle}
          onToggle={toggle}
          openFile={openFile}
          childDetail={parentTaskDetail(message, group.length)}
          childDetailForMessage={(item) => parentTaskDetail(item, 1)}
          hasChildren={(item) =>
            children.get(item.id.slice(5))?.some((child) => child.role === 'subagent') ?? false
          }
          renderChildren={(toolCallId, taskExpanded) =>
            children
              .get(toolCallId)
              ?.map((child) =>
                child.role === 'subagent' ? (
                  <MessageItem
                    key={child.id}
                    message={childWithUniqueSteps(child)}
                    inlineProcess
                    childTools={childTools.get(child.id.slice(9))}
                    expandedItems={expanded}
                    restoredExpanded={restoredExpanded.current}
                    expanded={expanded[child.id]}
                    showProcess={taskExpanded}
                    onToggle={onToggle}
                    openFile={openFile}
                  />
                ) : null,
              )
          }
        />
      ) : (
        <div key={message.presentationKey ?? message.id} className="message-group">
          <MessageItem
            userContentRef={userMessagePopRef(message, lastPoppedInput)}
            turnDiff={turnDiff}
            turnOutputs={turnOutputs}
            message={
              pauseReconnect
                ? { ...message, executionUnconfirmed: true }
                : childWithUniqueSteps(message)
            }
            childDetail={childDetail(message)}
            childTools={
              message.role === 'subagent' ? childTools.get(message.id.slice(9)) : undefined
            }
            expandedItems={expanded}
            restoredExpanded={restoredExpanded.current}
            expanded={expanded[message.id]}
            onToggle={onToggle}
            openFile={openFile}
            writeClipboardText={writeClipboardText}
            renderContent={renderMessageContent}
            renderAttachments={renderMessageAttachments}
            renderActions={renderMessageActions}
            showMetadata={
              message.role === 'user' ||
              (placement !== 'process' && (message.role !== 'assistant' || showReplyMetadata))
            }
            copyText={
              message.role === 'user' && message.settled && !message.delivery && message.text
                ? message.copyText === null
                  ? undefined
                  : (message.copyText ?? message.text)
                : assistantTurnCopies.get(message.id)
            }
            copyRole={message.role === 'user' ? 'user' : 'assistant'}
          />
        </div>
      );
    };
    const renderEntry = (
      entry: (typeof entries)[number],
      openTurns: string[],
      traceProcesses: RetainedEntry['traceProcesses'],
    ): Pick<RetainedEntry, 'content' | 'turnStatus'> => {
      if (!entry.turnId)
        return {
          content: (
            <Fragment key={entry.key}>{entry.groups.map((group) => renderGroup(group))}</Fragment>
          ),
        };
      const finalGroup = entry.groups.find(
        ([message]) => message?.id === finalReplyByTurn.get(entry.turnId!)?.id,
      );
      const agentSummaryContinuation = entry.continuation?.kind === 'agent_summary';
      const previousEntryKey =
        entry.continuation?.kind === 'linked' ? entry.continuation.previousEntryKey : undefined;
      const resultNotices = entry.groups.filter(
        ([message]) => message?.systemKind === 'agent_result',
      );
      const failureGroups = entry.groups.filter(([message]) => !!message && isTurnFailure(message));
      const processGroups = entry.groups.filter(
        (group) =>
          group !== finalGroup && group[0]?.systemKind !== 'agent_result' && !structural(group[0]!),
      );
      const sealed =
        finalGroup?.[0]?.sealedTurn ||
        processGroups.some((group) => group.some((message) => message.sealedTurn));
      const timing = timingByTurn.get(entry.turnId);
      const terminal = terminalByTurn.get(entry.turnId);
      const terminalStatus = terminal?.turnTerminalStatus;
      const activity =
        !terminalStatus && turnActivity?.turnId === entry.turnId ? turnActivity : undefined;
      const active =
        !sealed &&
        !terminalStatus &&
        (activity && !activity.unavailable
          ? isLiveTurn(activity)
          : !turnActivity &&
            entry.groups.some((group) => group.some((message) => !message.settled)));
      // A model/tool receipt does not end its owning Turn. A temporarily
      // unavailable activity still retains its last known unfinished lifecycle.
      const ongoing =
        !terminalStatus && failureGroups.length === 0 && (isOngoingTurn(activity) || active);
      const failed = terminalStatus
        ? terminalStatus === 'failed'
        : activity?.status === 'failed' || failureGroups.length > 0;
      const cancelled = terminalStatus
        ? terminalStatus === 'cancelled'
        : activity?.status === 'cancelled' ||
          processGroups.some((group) =>
            group.some((message) => message.role === 'assistant' && message.status === 'cancelled'),
          );
      const aborted = terminalStatus === 'aborted';
      const unsuccessful = failed || cancelled || aborted;
      const runningTool = runningToolTurns.has(entry.turnId);
      const waitingForContent = processGroups.length === 0;
      const preparationLabel =
        activity?.status === 'creating_session'
          ? uiText('creatingChat')
          : activity?.status === 'preparing'
            ? uiText('preparingReply')
            : undefined;
      const thinking =
        thinkingTurns.has(entry.turnId) ||
        (waitingForContent && activity?.responsePhase === 'thinking');
      const completed =
        !unsuccessful &&
        ((!!finalGroup && !ongoing) ||
          terminalStatus === 'completed' ||
          activity?.status === 'completed');
      // The Run owns response activity across model/tool/approval phases. A
      // temporary observation failure is not a terminal fact. Only the last
      // entry for an exact Turn carries its indicator, outside process collapse.
      const lastTurnEntry = entry === lastEntryByTurn.get(entry.turnId);
      const resuming =
        lastTurnEntry &&
        turnActivity?.turnId === entry.turnId &&
        turnActivity.responsePhase === 'resuming' &&
        !turnActivity.unavailable &&
        !turnActivity.executionUnconfirmed &&
        (turnActivity.status === 'preparing' || turnActivity.status === 'running');
      const responding =
        lastTurnEntry &&
        !terminalStatus &&
        !processGroups.some((group) =>
          group.some(
            (message) =>
              message.systemKind === 'model_connection' &&
              !message.modelReconnectTurnId &&
              !message.settled,
          ),
        ) &&
        (activity ? isLiveTurn(activity) : active && !completed && !unsuccessful);
      const waitingForAgents =
        responding && !activity?.executionUnconfirmed && activity?.status !== 'cancelling'
          ? activity?.waitingForAgents
          : undefined;
      const agentWaitLabel =
        typeof waitingForAgents === 'number'
          ? uiText('waitingForSubagents', [waitingForAgents])
          : waitingForAgents
            ? uiText('waitingForSubagentResults')
            : undefined;
      const ended = completed || unsuccessful;
      const finishedDuration =
        lastTurnEntry && ended
          ? turnElapsedMilliseconds(timing?.turnStartedAtMs, timing?.turnFinishedAtMs)
          : undefined;
      const finishedLabel =
        finishedDuration === undefined
          ? uiText('durationUnknown')
          : uiText('elapsed', [formatTurnElapsed(finishedDuration)]);
      // The Run can end before its final saved reply replaces the live body.
      const lastProcessMessage = processGroups.at(-1)?.[0];
      const retainingReply =
        completed &&
        !finalReplyByTurn.has(entry.turnId) &&
        lastProcessMessage?.role === 'assistant' &&
        !lastProcessMessage.settled;
      const trackOpen = (id: string) => {
        openTurns.push(id);
        if (restore.current) restoredExpanded.current.add(id);
      };
      const eligibleForTurnReview =
        lastTurnEntry &&
        ended &&
        !entry.intermediateReply &&
        (!entry.conversationTurnId || lastByOwner.get(entry.conversationTurnId) === entry) &&
        !retainingReply &&
        !pendingTraceToolTurns?.has(entry.turnId) &&
        (!missingEarlierHistory ||
          contiguousInputTurns.has(entry.turnId) ||
          (!!entry.conversationTurnId && contiguousOwners.has(entry.conversationTurnId)));
      const turnOutputs =
        ((finalGroup && finalGroup[0]?.id === finalReplyByTurn.get(entry.turnId)?.id) ||
          (!finalReplyByTurn.has(entry.turnId) &&
            lastTurnEntry &&
            (ended || failureGroups.length > 0))) &&
        renderTurnOutputs?.({
          turnId: entry.turnId,
          finalMessageId: finalGroup?.[0]?.id,
          finalReplyText:
            terminalStatus === 'completed' &&
            !entry.intermediateReply &&
            finalGroup?.[0]?.role === 'assistant' &&
            finalGroup[0].settled &&
            finalGroup[0].finalReply
              ? (finalGroup[0].copyText ?? undefined)
              : undefined,
          terminalStatus,
        });
      const snapshotOnly = Boolean(
        traceTurns &&
          terminalStatus &&
          (!finalGroup || finalGroup[0]?.settled) &&
          (toolsByTurn.get(entry.turnId)?.length || terminalStatus !== 'completed'),
      );
      const turnDiff =
        eligibleForTurnReview &&
        renderTurnDiff?.(entry.turnId, entry.conversationTurnId, snapshotOnly);
      if (traceTurns) {
        // Completion facts can reach the end of the projection before the owning
        // history. Keep its file reader available while the turn header waits.
        if (
          completed &&
          !finalGroup &&
          processGroups.length === 0 &&
          resultNotices.length === 0 &&
          !inputTurns.has(entry.turnId)
        )
          return {
            content: (
              <Fragment key={entry.key}>
                {turnOutputs}
                {turnDiff}
              </Fragment>
            ),
            turnStatus: 'completed',
          };
        const turnKey = `turn:${entry.turnId}:complete`;
        const traceLayoutPending =
          windowHistory &&
          sealed &&
          !committedOpenTurns.current.includes(turnKey) &&
          ((missingEarlierHistory && !contiguousInputTurns.has(entry.turnId)) ||
            pendingTraceToolTurns?.has(entry.turnId));
        const messages = processGroups.flat();
        const lastMessage = messages.at(-1);
        const previousProcess = committedTraceProcesses.current.get(turnKey);
        const liveReplyKey =
          !finalGroup && lastMessage?.role === 'assistant'
            ? (lastMessage.presentationKey ?? lastMessage.id)
            : undefined;
        // Activity may briefly disappear after a tool receipt or text snapshot.
        // Preserve the committed parent without inferring a running status.
        const awaitingActivity =
          lastTurnEntry &&
          !ended &&
          !sealed &&
          !entry.intermediateReply &&
          !agentSummaryContinuation &&
          (!activity || activity.unavailable || activity.executionUnconfirmed);
        const awaitingReplyReceipt =
          awaitingActivity && !!liveReplyKey && previousProcess?.liveReply?.key === liveReplyKey;
        const retainProcess =
          ongoing || awaitingReplyReceipt || (awaitingActivity && previousProcess?.liveProcess);
        const holdReplyHeader = awaitingReplyReceipt && previousProcess?.liveReply?.headerVisible;
        const showElapsed = lastTurnEntry && ended && (!sealed || finishedDuration !== undefined);
        const shared = sharedTurnSummaries.get(entry.key);
        const sharedHeader = shared?.showHeader ? shared.summary : undefined;
        const sharedProcess = shared?.userProcess;
        const disclosureKey = sharedProcess?.key ?? turnKey;
        const showOwnElapsed = !shared && showElapsed && !entry.continuation;
        const showRunning =
          sharedHeader?.kind === 'running' ||
          (!shared &&
            lastTurnEntry &&
            !ended &&
            !agentWaitLabel &&
            activity?.status === 'running' &&
            !activity.hideRunningStatus &&
            !activity.executionUnconfirmed &&
            (!activity.unavailable || timing?.turnStartedAtMs !== undefined));
        // Keep the trailing live body and its saved final reply under the same
        // keyed parent, outside the process disclosure.
        const reply =
          finalGroup?.[0] ??
          ((!showElapsed || completed) &&
          lastMessage?.role === 'assistant' &&
          !lastMessage.interruptedReplyInActivity
            ? lastMessage
            : undefined);
        const hasBrowserTask = browserTasks.has(entry.turnId);
        const cards = [...(browserTasks.get(entry.turnId) ?? [])];
        const firstActions = new Map(
          cards.map((card) => [card, card.steps.find((step) => visible.has(step))]),
        );
        // A browser preview can share an ordered trace with consecutive
        // browser actions and intervening reasoning. Other work stays separate.
        type BrowserCard = (typeof cards)[number];
        type BrowserBlock = { browser: Message | undefined; card?: BrowserCard; trace?: Message[] };
        type Block = Message[] | BrowserBlock;
        const traceCards = new Set<BrowserCard>();
        let priorBrowser: BrowserCard | undefined;
        let priorBrowserIssue = false;
        for (const group of processGroups) {
          const row = group[0]!;
          if (row.tracePending) continue;
          const card = row.browserNoPage ? undefined : browserOwner.get(row.id);
          const issue = !!card && !!browserReceiptLabel(row);
          // A terminal open receipt belongs to the trace even when it is the
          // only action. Its starting preview must not draw a second copy.
          if (card && issue && row === firstActions.get(card)) traceCards.add(card);
          if (
            priorBrowser &&
            (row.role === 'thinking' || (card === priorBrowser && (issue || priorBrowserIssue)))
          )
            traceCards.add(priorBrowser);
          if (row.role !== 'thinking') {
            priorBrowser = card;
            priorBrowserIssue = issue;
          }
        }
        const blocks: Block[] = [];
        let browserChain: { owner: BrowserCard; block: BrowserBlock } | undefined;
        let browserUpdate: Message | undefined;
        let computerSteps: Message[] | undefined;
        for (const group of processGroups) {
          const message = group[0]!;
          // A running or unsuccessful turn opens its process automatically.
          // Superseded drafts belong only in an explicitly opened history.
          if (message.interruptedReplyInActivity && !completed) continue;
          // Computer actions and adjacent reasoning keep their original order.
          // An independent tool or a different app starts a new trace.
          const computer = isComputerTraceStep(message);
          if (!computer && message.role !== 'thinking' && !message.tracePending)
            computerSteps = undefined;
          const card = browserOwner.get(message.id);
          if (
            card &&
            !message.browserNoPage &&
            traceCards.has(card) &&
            group.length === 1 &&
            !message.tracePending
          ) {
            browserUpdate = undefined;
            if (browserChain?.owner !== card) {
              const block: BrowserBlock = {
                browser: message,
                card: message === firstActions.get(card) ? card : undefined,
                trace: [],
              };
              blocks.push(block);
              browserChain = { owner: card, block };
            }
            browserChain.block.trace!.push(...group);
            continue;
          }
          if (browserChain && message.role === 'thinking' && !message.tracePending) {
            browserChain.block.trace!.push(...group);
            continue;
          }
          if (!message.tracePending) browserChain = undefined;
          if (card && group.length === 1) {
            const firstAction = firstActions.get(card);
            // An action belongs to the card even while waiting for dispatch.
            // Decisions, errors and recovery keep their own positions.
            const ordinary =
              !message.approval &&
              !message.toolStopping &&
              !message.decisionRefresh &&
              (message.status === 'queued' ||
                (cancelled &&
                  (message.status === 'cancelled' || message.status === 'interrupted') &&
                  message.settled &&
                  !message.executionUnconfirmed) ||
                message.status === 'running' ||
                (message.status === 'completed' && message.dispatchCommitted !== false));
            if (ordinary && message !== firstAction) {
              browserUpdate = message;
              continue;
            }
            browserUpdate = undefined;
            if (!ordinary && !message.tracePending) blocks.push(group);
            blocks.push({ browser: message, card: message === firstAction ? card : undefined });
            continue;
          }
          if (browserUpdate) {
            if (message.tracePending) continue;
            const prior = blocks.at(-1);
            if (
              message.role !== 'thinking' ||
              !Array.isArray(prior) ||
              prior.at(-1)?.role !== 'thinking'
            )
              blocks.push({ browser: browserUpdate });
            browserUpdate = undefined;
          }
          if (computer && !message.tracePending) {
            if (!computerSteps || computerSteps[0]?.target !== message.target) {
              computerSteps = [];
              blocks.push(computerSteps);
            }
            const turnTools = toolsByTurn.get(entry.turnId);
            computerSteps.push(...group.map((step) => withComputerReadback(step, turnTools)));
            continue;
          }
          if (computerSteps && message.role === 'thinking' && !message.tracePending) {
            computerSteps.push(...group);
            continue;
          }
          const previous = blocks.at(-1);
          if (
            Array.isArray(previous) &&
            previous[0] &&
            ((isConversationTraceStep(message) &&
              isConversationTraceStep(previous[0]) &&
              !isComputerTraceStep(previous[0])) ||
              (isImageGenerationTool(message) &&
                isImageGenerationTool(previous[0]) &&
                message.turnId === previous[0].turnId &&
                !message.tracePending))
          )
            previous.push(...group);
          else if (!message.tracePending) blocks.push([...group]);
        }
        // A trailing browser action ends the active thinking indicator.
        if (browserUpdate) blocks.push({ browser: browserUpdate });
        // The native page can be reported before the first tool row arrives.
        if (lastTurnEntry)
          for (const card of cards)
            if (!firstActions.get(card)) blocks.push({ browser: undefined, card });
        const precedingMessage = (index: number) => {
          const previous = blocks[index - 1];
          return Array.isArray(previous) ? previous[0] : previous?.browser;
        };
        const segments: { start: number; blocks: Block[]; collapsible: boolean }[] = [];
        for (const [index, block] of blocks.entries()) {
          const message = Array.isArray(block) ? block[0] : undefined;
          const collapsible =
            message !== undefined &&
            (message.role !== 'assistant' || message.interruptedReplyInActivity === true) &&
            message.systemKind !== 'model_connection' &&
            !isImageGenerationTool(message) &&
            !isComputerTraceStep(message);
          const previous = segments.at(-1);
          if (collapsible && previous?.collapsible) previous.blocks.push(block);
          else segments.push({ start: index, blocks: [block], collapsible });
        }
        // An ordinary folded historical process needs only a disclosure. The
        // owning host supplies verified rows when it is opened or restored.
        if (
          lastTurnEntry &&
          completed &&
          finalGroup &&
          (deferredTools?.turns.has(entry.turnId) || pendingTraceToolTurns?.has(entry.turnId)) &&
          !segments.some((segment) => segment.collapsible)
        )
          segments.push({ start: blocks.length, blocks: [], collapsible: true });
        const showFailureFallback =
          !terminal?.suppressFailureNotice && !detailedFailureTurns.has(entry.turnId);
        const waitingNotice = lastTurnEntry
          ? failed && showFailureFallback
            ? 'turnEndedUnexpectedly'
            : aborted && showFailureFallback
              ? 'turnInterrupted'
              : cancelled
                ? terminal?.suppressStopNotice ||
                  cards.some((card) => {
                    const last = card.steps.at(-1);
                    return (
                      last?.settled &&
                      !last.executionUnconfirmed &&
                      (last.status === 'cancelled' ||
                        last.status === 'interrupted' ||
                        (last.status === 'completed' && last.browserTask?.phase === 'active')) &&
                      !card.steps.some(
                        (step) => step.status === 'unknown' || step.status === 'recovery_required',
                      )
                    );
                  })
                  ? undefined
                  : 'youStoppedThis'
                : activity?.status === 'recovery_required'
                  ? 'recoveryRequired'
                  : activity?.status === 'cancelling'
                    ? 'stopping'
                    : activity?.status === 'queued'
                      ? 'pending'
                      : activity?.status === 'waiting' &&
                          !activity.executionUnconfirmed &&
                          !runningTool
                        ? 'waiting'
                        : !reply &&
                            blocks.length === 0 &&
                            !hasBrowserTask &&
                            !activity?.executionUnconfirmed &&
                            !activity?.unavailable
                          ? 'preparing'
                          : undefined
          : undefined;
        const separateWaitingLabel =
          shared?.summary?.kind === 'notice' && shared.summary.key === waitingNotice
            ? undefined
            : waitingNotice === 'preparing'
              ? preparationLabel
              : waitingNotice
                ? uiText(waitingNotice)
                : undefined;
        // Once a stopped Run has actually been continued, its stop notice is
        // historical process content, not a terminal notice of the logical Turn.
        const historicalStopNotice =
          !!sharedProcess && entry.intermediateReply && waitingNotice === 'youStoppedThis';
        if (historicalStopNotice && !segments.at(-1)?.collapsible)
          segments.push({ start: blocks.length, blocks: [], collapsible: true });
        const hasProcess =
          !agentSummaryContinuation &&
          lastTurnEntry &&
          (sealed || showElapsed || retainProcess) &&
          segments.some((segment) => segment.collapsible);
        const canToggleProcess = sharedProcess
          ? !!shared?.showHeader && sharedProcess.collapsible && !sharedProcess.unsuccessful
          : hasProcess && !unsuccessful;
        const pendingChildren = blocks.some(
          (block) => Array.isArray(block) && block[0]?.agentWorkPending,
        );
        const open = sharedProcess
          ? sharedProcess.unsuccessful ||
            (expanded[disclosureKey] ??
              (sharedProcess.ongoing ||
                committedTraceProcesses.current.get(disclosureKey)?.open ||
                false))
          : unsuccessful ||
            (expanded[turnKey] ?? (pendingChildren || (previousProcess?.open ?? ongoing)));
        const pendingReplyLabel =
          holdReplyHeader &&
          activity?.status === 'running' &&
          activity.executionUnconfirmed &&
          !activity.unavailable &&
          !activity.hideRunningStatus &&
          !shared &&
          !separateWaitingLabel
            ? previousProcess?.liveReply?.runningLabel
            : undefined;
        if (!agentSummaryContinuation && lastTurnEntry) {
          if (showElapsed || retainProcess)
            traceProcesses.set(turnKey, {
              open,
              liveProcess: !!(hasProcess && retainProcess),
              ...(liveReplyKey && !unsuccessful && (ongoing || awaitingReplyReceipt)
                ? {
                    liveReply: {
                      key: liveReplyKey,
                      runningLabel:
                        showRunning && !activity?.automaticAgentSummary
                          ? runningTurnLabel()
                          : pendingReplyLabel,
                      headerVisible: !!(
                        hasProcess ||
                        sharedHeader ||
                        showOwnElapsed ||
                        showRunning ||
                        holdReplyHeader
                      ),
                    },
                  }
                : {}),
            });
          if (open && (hasProcess || ongoing) && !traceLayoutPending) trackOpen(turnKey);
        }
        const processLabel = showRunning
          ? sharedHeader?.kind === 'running'
            ? sharedHeader.label
            : activity?.automaticAgentSummary
              ? agentSummaryTurnLabel()
              : runningTurnLabel()
          : sharedHeader?.kind === 'elapsed'
            ? sharedHeader.duration === undefined
              ? uiText('durationUnknown')
              : uiText('elapsed', [formatTurnElapsed(sharedHeader.duration)])
            : showOwnElapsed
              ? finishedLabel
              : sharedHeader?.kind === 'notice'
                ? uiText(sharedHeader.key)
                : (separateWaitingLabel ?? uiText('activity'));
        const waitingInSummary =
          hasProcess && !showElapsed && !!separateWaitingLabel && !showRunning;
        const statusContent =
          showRunning || pendingReplyLabel ? (
            <RunningTurnStatus
              startedAtMs={
                sharedHeader?.kind === 'running'
                  ? sharedHeader.startedAtMs
                  : activity?.responsePhase === 'reconnecting'
                    ? undefined
                    : timing?.turnStartedAtMs
              }
              timerUntilMs={
                sharedHeader?.kind === 'running'
                  ? sharedHeader.timerUntilMs
                  : activity?.timerUntilMs
              }
              label={pendingReplyLabel ?? processLabel}
              pendingLabel={pendingReplyLabel ? processLabel : undefined}
            />
          ) : (
            <span
              className="agent-turn-status-label"
              role={waitingInSummary || sharedHeader?.kind === 'notice' ? 'status' : undefined}
            >
              {processLabel}
            </span>
          );
        const turnActive =
          !sealed &&
          !ended &&
          !activity?.executionUnconfirmed &&
          (!activity || activity.status === 'running' || activity.status === 'waiting');
        const renderBody = (group: Message[], showReply = false, defer = false) => {
          const message = group[0]!;
          const imageTool = isImageViewTool(message);
          // A short reply can arrive with its first saved snapshot while the
          // guided process is still waiting for its terminal status.
          const reserveReplyActions =
            showReply &&
            lastTurnEntry &&
            !renderMessage &&
            !unsuccessful &&
            (ongoing ||
              completed ||
              awaitingReplyReceipt ||
              (retainProcess && messages.at(-2)?.inputKind === 'input.steer')) &&
            message.role === 'assistant' &&
            !message.finalReply &&
            !entry.intermediateReply &&
            !agentSummaryContinuation;
          return (
            <div
              key={message.presentationKey ?? message.id}
              className={cn('agent-turn-body', message.finalReply && 'agent-turn-final')}
              data-reply-actions-pending={reserveReplyActions || undefined}
            >
              <HistorySection
                defer={defer}
                render={() =>
                  renderGroup(group, showReply || message.finalReply ? 'result' : 'process', {
                    defaultImageOpen: imageTool && ongoing && turnActive,
                    parentDisclosureOpen: !imageTool || !hasProcess || open,
                    showReplyMetadata:
                      message.finalReply === true &&
                      !entry.intermediateReply &&
                      // A verified summary owns the footer even while its copy body is pending.
                      (!agentSummaryContinuation || message === finalGroup?.[0]),
                    turnDiff: message.id === finalGroup?.[0]?.id ? turnDiff : undefined,
                    turnOutputs: message.id === finalGroup?.[0]?.id ? turnOutputs : undefined,
                  })
                }
              />
            </div>
          );
        };
        const renderBlock = (
          block: Block,
          index: number,
          browser?: { historyLabel?: string; pageAction?: ReactNode },
        ): ReactNode => {
          if (!Array.isArray(block)) {
            const { card, trace } = block;
            if (!card) return trace ? renderBlock(trace, index, {}) : null;
            const history = trace ?? card.history;
            // A terminal turn can arrive one read before the last browser
            // receipt. Do not treat an intermediate observation as cleanup.
            const awaitingReceipt =
              completed &&
              !card.ended &&
              pendingTraceToolTurns?.has(entry.turnId!) &&
              card.steps.at(-1)?.browserTask?.phase === 'active';
            const outcome =
              terminalStatus ??
              (cancelled ? 'cancelled' : failed ? 'failed' : completed ? 'completed' : undefined);
            return (
              <BrowserTaskCard
                key={card.key}
                turnId={card.key}
                messages={card.history}
                renderTrace={(label, pageAction) =>
                  history.length
                    ? renderBlock(history, index, {
                        historyLabel: trace ? undefined : label,
                        pageAction,
                      })
                    : null
                }
                cancelling={activity?.status === 'cancelling'}
                ended={
                  !awaitingReceipt &&
                  (card.ended || !!sealed || timing?.turnFinishedAtMs !== undefined)
                }
                outcome={awaitingReceipt ? undefined : outcome}
              />
            );
          }
          const browserChain = !!browser;
          const cardHistory = browser?.historyLabel !== undefined;
          const first = block[0]!;
          if (isImageGenerationTool(first))
            return (
              <GeneratedImageSwitcher
                key={first.presentationKey ?? first.id}
                messages={block}
                render={(image) => renderGroup([image], 'process')}
              />
            );
          if (!browserChain && !isComputerTraceStep(first) && !isConversationTraceStep(first))
            return renderBody(block, first === reply);
          const steps = block.filter((item) => !item.tracePending);
          const tools = steps.filter((item) => item.role === 'tool');
          const currentTrace =
            ongoing && !ended && lastTurnEntry && !reply && index === blocks.length - 1;
          const waiting = turnActive ? traceInteraction(tools) : undefined;
          const interaction = waiting?.title;
          const runningTool = turnActive ? latestRunningTraceTool(tools) : undefined;
          const trailing = block.at(-1);
          const activeReasoning =
            turnActive && currentTrace && (!activity || activity.status === 'running')
              ? steps.find(
                  (step) =>
                    step.role === 'thinking' &&
                    !step.settled &&
                    !step.executionUnconfirmed &&
                    (step.reasoningActive ??
                      (step === trailing && (!!step.text.trim() || !!step.reasoningSource))),
                )
              : undefined;
          const latestTool = currentTrace ? tools.at(-1) : undefined;
          // A settled plan result belongs in the ordered steps, not in the heading above them.
          const repeatPlanTool =
            steps.length > 1 && latestTool?.settled && latestTool.toolName?.startsWith('planning.');
          const completedSummary =
            !interaction && !runningTool && !activeReasoning && !currentTrace;
          const headingTool =
            runningTool ?? (activeReasoning || repeatPlanTool ? undefined : latestTool);
          const browserIssue =
            completedSummary && !headingTool ? incompleteBrowserTrace(tools) : undefined;
          const browserSummary =
            !interaction &&
            (headingTool
              ? headingTool.toolName === 'browser_execute'
              : !!browserIssue ||
                ((browserChain || !hasBrowserTask) &&
                  !activeReasoning &&
                  completedBrowserTrace(tools)));
          const receiptLabel =
            browserChain && steps.length === 1 ? browserReceiptLabel(first) : undefined;
          const singleReceipt =
            !!receiptLabel &&
            (browserResultUnconfirmed(first) || !!browserStartupFailureDetail(first));
          const computer = isComputerTraceStep(first);
          const outcome = mcpLoginTraceOutcome(tools, interaction);
          const parts =
            !computer && !outcome && headingTool ? toolTraceParts(headingTool) : undefined;
          const computerIssue =
            computer &&
            ((!runningTool && !activeReasoning) ||
              tools.some(
                (step) =>
                  (step.status === 'unknown' &&
                    step.computerAction?.windowReceipt?.kind === 'unknown') ||
                  (step.status === 'completed' &&
                    step.computerAction?.windowReceipt?.kind === 'delivered'),
              ))
              ? (interaction ?? computerTraceIssue(tools))
              : undefined;
          const summary = computer
            ? [commonText('computerControl'), computerTargetLabel(first.target)]
                .filter(Boolean)
                .join(' · ')
            : (outcome ??
              parts?.[0] ??
              (activeReasoning
                ? uiText('thinking')
                : tools.length
                  ? browserSummary
                    ? browserIssue && !tools.some(completedBrowserTool)
                      ? toolTraceLabel(browserIssue)
                      : browserIssue
                        ? uiText('browserActionsExecuted')
                        : browserActivityLabel(
                            tools.find((item) => item.toolName === 'browser_execute'),
                          )
                    : completedToolActions(tools, completedSummary) || uiText('toolExecution')
                  : uiText('thought')));
          const summaryTool = computer
            ? (runningTool ?? first)
            : (waiting?.tool ??
              headingTool ??
              (completedSummary && !browserSummary ? tools.find(completedToolSummary) : undefined));
          const boundary = precedingMessage(index);
          const id =
            computer || browserChain
              ? `activity-group:${first.presentationKey ?? first.id}`
              : boundary
                ? traceKey(boundary)
                : `trace-turn:${entry.key}`;
          const running = !interaction && (!!runningTool || !!activeReasoning);
          const showProgress =
            !agentWaitLabel &&
            (running ||
              (!interaction && currentTrace && turnActive && activity?.status === 'running'));
          if ((computer || browserChain || !hasProcess || open) && expanded[id] === true)
            trackOpen(id);
          return (
            <ConversationTrace
              key={id}
              id={id}
              steps={steps}
              groupSingleStep={browserChain}
              iconAction={browser?.pageAction}
              label={
                receiptLabel
                  ? [receiptLabel, toolTarget(first)].filter(Boolean).join(' · ')
                  : (browser?.historyLabel ?? summary)
              }
              browserSummary={browserSummary}
              target={cardHistory || receiptLabel ? undefined : parts?.[1]}
              headingTool={cardHistory ? first : summaryTool}
              chainActive={currentTrace && turnActive && !activity?.unavailable}
              running={running}
              showProgress={showProgress}
              activeReasoning={activeReasoning}
              interactionTitle={interaction}
              statusDescription={computerIssue}
              summarizeTools={completedSummary}
              processOpen={computer || browserChain || !hasProcess || open}
              notice={
                turnActive &&
                block.some((item) => item.toolStopping && !item.executionUnconfirmed) && (
                  <p className="conversation-turn-notice" role="status">
                    {uiText('stopRequestedWaitingForTheResult')}
                  </p>
                )
              }
              expanded={expanded}
              restoredExpanded={restoredExpanded.current}
              onToggle={onTraceToggle}
              renderTool={(item, parentDisclosureOpen, traceSummaryTitle) =>
                cardHistory && item.toolName === 'shell_execute' ? (
                  <ToolRow message={item} label={uiText('ranCommand')} hideTarget />
                ) : (
                  renderGroup(
                    [
                      steps.length === 1 && !item.settled && activity?.executionUnconfirmed
                        ? { ...item, executionUnconfirmed: true }
                        : item,
                    ],
                    'trace',
                    { parentDisclosureOpen, traceSummaryTitle, directTraceDetails: singleReceipt },
                  )
                )
              }
              renderReasoning={renderReasoning}
              renderReasoningPreview={renderReasoningPreview}
              readReasoningFacts={
                historyEntryFacts && !loading
                  ? (step) => [
                      savedMessageSignature(messageSignatures.current, step),
                      ...historyEntryFacts([step]),
                    ]
                  : undefined
              }
            />
          );
        };
        const processId = (start: number) =>
          `${traceContentId}-${encodeURIComponent(JSON.stringify(entry.key))}-${start}`;
        // Keep the interruption notice and any recovery UI, even when there
        // is no process or reply to put under an elapsed-time heading.
        const emptyInterruption =
          unsuccessful && !sharedHeader && !turnsWithOutput.has(entry.turnId);
        const process =
          (sharedProcess && !shared?.showHeader) || emptyInterruption ? null : canToggleProcess ? (
            <TurnSummary
              label={processLabel}
              open={open}
              contentIds={segments
                .filter((segment) => segment.collapsible)
                .map(({ start }) => processId(start))
                .join(' ')}
            >
              {statusContent}
            </TurnSummary>
          ) : hasProcess || sharedHeader || showOwnElapsed || showRunning || holdReplyHeader ? (
            <div key={turnKey} className="agent-turn-summary agent-turn-summary-static">
              {statusContent}
            </div>
          ) : null;
        const longTurn =
          windowHistory &&
          !focusMessage &&
          !showAllHistory &&
          segments.length > 48 &&
          !unsuccessful;
        const content = segments.flatMap<ReactNode>(
          ({ start, blocks: section, collapsible }, segmentIndex) => {
            // Historical tools in the first page can belong to a block whose
            // beginning or classification is still being read. Keep prose readable.
            const renderSection = () =>
              collapsible && traceLayoutPending
                ? null
                : [
                    ...section.map((block, index) => renderBlock(block, start + index)),
                    ...(historicalStopNotice && segmentIndex === segments.length - 1
                      ? [
                          <small
                            key="historical-stop"
                            className="conversation-turn-notice"
                            role="status"
                          >
                            {separateWaitingLabel}
                          </small>,
                        ]
                      : []),
                  ];
            const first = section[0];
            const head = Array.isArray(first) ? first[0] : undefined;
            const distant = longTurn && segmentIndex < segments.length - 28;
            if (!hasProcess || !collapsible) {
              if (
                distant &&
                section.length === 1 &&
                Array.isArray(first) &&
                head?.role === 'assistant' &&
                head !== reply &&
                head.settled &&
                !head.delivery &&
                !head.hasAttachments &&
                head.text.length < 120 &&
                !isConversationTraceStep(head) &&
                !isImageGenerationTool(head)
              )
                return [renderBody(first, false, true)];
              return renderSection();
            }
            const boundary = precedingMessage(start);
            return [
              <DeferredProcessContent
                key={boundary ? `process:${traceKey(boundary)}` : turnKey}
                id={processId(start)}
                open={open}
                aria-busy={
                  traceLayoutPending || pendingTraceToolTurns?.has(entry.turnId!) || undefined
                }
                className="agent-turn-content"
                render={() => (
                  <HistorySection
                    defer={
                      !!(
                        distant &&
                        section.length === 1 &&
                        Array.isArray(first) &&
                        first.length &&
                        first.every(
                          (row) =>
                            row.role === 'tool' &&
                            row.settled &&
                            row.status === 'completed' &&
                            row.toolName === 'read_file' &&
                            !row.approval &&
                            !row.tracePending,
                        )
                      )
                    }
                    render={() => (
                      <div className="conversation-trace-process">{renderSection()}</div>
                    )}
                  />
                )}
              />,
            ];
          },
        );
        if (lastTurnEntry && terminalStatus && (terminalStatus !== 'completed' || finalGroup))
          content.push(
            <Fragment key="turn-details">
              {renderTurnDetails?.({ turnId: entry.turnId, terminalStatus })}
            </Fragment>,
          );
        if (finalGroup) content.push(renderBody(finalGroup, true));
        const chainLinkTarget = chainLinkTargets.has(entry.key);
        return {
          turnStatus: terminalStatus ?? activity?.status ?? (completed ? 'completed' : 'unknown'),
          content: (
            <ConversationTraceSegment
              key={entry.key}
              open={(hasProcess || canToggleProcess) && open}
              onOpenChange={
                canToggleProcess ? (next) => onTraceToggle(disclosureKey, next) : undefined
              }
              className={cn('conversation-trace-turn', hasProcess && 'agent-turn-process')}
              data-conversation-entry-key={
                preserveReadingAnchor && entry.anchorWithinTurn ? entry.key : undefined
              }
              data-conversation-turn-entry={chainLinkTarget ? entry.key : undefined}
              data-conversation-turn-id={entry.conversationTurnId}
              data-conversation-turn-continuation={entry.continuation ? true : undefined}
              data-intermediate-reply={entry.intermediateReply || undefined}
              data-live-process={retainProcess || undefined}
              tabIndex={chainLinkTarget ? -1 : undefined}
              data-instant-open={
                (hasProcess &&
                  (sharedProcess
                    ? sharedProcess.unsuccessful ||
                      (sharedProcess.ongoing && expanded[disclosureKey] === undefined)
                    : unsuccessful ||
                      ((retainProcess || pendingChildren) && expanded[turnKey] === undefined))) ||
                undefined
              }
              data-restored-expanded={
                (hasProcess && restoredExpanded.current.has(disclosureKey)) || undefined
              }
            >
              {previousEntryKey && (
                <NativeButton
                  type="button"
                  className="conversation-turn-chain-link"
                  onClick={() => jumpToTurnEntry(previousEntryKey)}
                >
                  <HugeiconsIcon icon={Link01Icon} aria-hidden="true" />
                  {uiText('viewPreviousReply')}
                </NativeButton>
              )}
              {resultNotices.map((group) => renderBody(group))}
              {process}
              {content}
              {!finalGroup && turnOutputs}
              {!finalGroup && turnDiff}
              {resuming && <ResponseStatus label={uiText('conversationProjectionThinking')} />}
              {separateWaitingLabel && !waitingInSummary && !historicalStopNotice && (
                <small className="conversation-turn-notice" role="status">
                  {separateWaitingLabel}
                </small>
              )}
              {agentWaitLabel && !activity?.agentWaitInGroup && (
                <small className="conversation-turn-notice" role="status">
                  {agentWaitLabel}
                </small>
              )}
            </ConversationTraceSegment>
          ),
        };
      }
      const liveNote = resuming
        ? uiText('conversationProjectionThinking')
        : responding
          ? ((activity?.agentWaitInGroup ? undefined : agentWaitLabel) ??
            (active && thinking && !runningTool && (!activity || activity.status === 'running')
              ? uiText('conversationProjectionThinking')
              : waitingForContent
                ? (preparationLabel ??
                  (activity?.responsePhase === 'preparing' ? uiText('preparingReply') : undefined))
                : undefined))
          : undefined;
      const stateLabel = !lastTurnEntry
        ? undefined
        : diagnostics &&
            !terminalStatus &&
            activity?.executionUnconfirmed &&
            isOngoingTurn(activity)
          ? uiText('executionStatusUnverified')
          : diagnostics && !terminalStatus && activity?.unavailable
            ? uiText('lastConfirmedState')
            : ended
              ? finishedDuration === undefined
                ? uiText('durationUnknown')
                : uiText('duration')
              : activity?.status === 'recovery_required'
                ? uiText('recoveryRequired')
                : activity?.status === 'cancelling'
                  ? uiText('stopping')
                  : activity?.status === 'waiting'
                    ? uiText('waiting')
                    : activity?.status === 'queued'
                      ? uiText('pending')
                      : responding && !liveNote
                        ? runningTurnLabel()
                        : undefined;
      const showProcess = processGroups.length > 0;
      const settled =
        !!terminalStatus ||
        failureGroups.length > 0 ||
        ['completed', 'failed', 'cancelled'].includes(activity?.status ?? '') ||
        (!!finalGroup && !ongoing);
      // Settlement regroups the final reply outside the process. Start a new
      // container so the old process cannot repaint during its exit animation.
      const turnKey = `turn:${entry.turnId}:${settled && !retainingReply ? 'complete' : 'process'}`;
      const canToggleProcess = settled && !unsuccessful;
      const open = !canToggleProcess || (expanded[turnKey] ?? retainingReply);
      // Cold history and restored readings start at their full height. Replaying
      // the default-open process moves the transcript for the entire animation.
      // A later user toggle removes this marker and keeps the normal animation.
      if (showProcess && open) trackOpen(turnKey);
      const statusContent = (
        <span
          className="agent-turn-status-label"
          role={active && stateLabel !== undefined ? 'status' : undefined}
        >
          {stateLabel ?? uiText('activity')}
          {lastTurnEntry &&
            (activity?.status !== 'running' || activity.responsePhase !== 'reconnecting') &&
            (!ended || finishedDuration !== undefined) && (
              <TurnElapsed
                startedAtMs={timing?.turnStartedAtMs}
                finishedAtMs={timing?.turnFinishedAtMs}
                prefix={
                  finishedDuration !== undefined ? ' ' : uiText('conversationProjectionDuration')
                }
              />
            )}
        </span>
      );
      return {
        content: (
          <section
            key={entry.key}
            className="agent-turn"
            data-turn-status={
              failed
                ? 'failed'
                : cancelled
                  ? 'cancelled'
                  : aborted
                    ? 'aborted'
                    : (terminalStatus ?? activity?.status ?? (active ? 'running' : 'unknown'))
            }
          >
            {showProcess && (
              <Collapsible
                key={turnKey}
                asChild
                open={open}
                disabled={!canToggleProcess}
                onOpenChange={canToggleProcess ? (next) => onToggle(turnKey, next) : undefined}
              >
                <div
                  className="agent-turn-process"
                  data-instant-open={!canToggleProcess || undefined}
                  data-restored-expanded={restoredExpanded.current.has(turnKey) || undefined}
                >
                  {canToggleProcess ? (
                    <TurnSummary
                      label={
                        finishedDuration === undefined
                          ? (stateLabel ?? uiText('activity'))
                          : finishedLabel
                      }
                      open={open}
                      contentIds={`${traceContentId}-${encodeURIComponent(entry.key)}`}
                    >
                      {statusContent}
                    </TurnSummary>
                  ) : (
                    <div className="agent-turn-summary-row">
                      <div
                        className="agent-turn-summary agent-turn-summary-static"
                        role={settled ? undefined : 'status'}
                      >
                        {statusContent}
                      </div>
                    </div>
                  )}
                  <DeferredProcessContent
                    id={`${traceContentId}-${encodeURIComponent(entry.key)}`}
                    open={open}
                    className="agent-turn-content"
                    render={() => (
                      <section
                        className="agent-turn-process-messages"
                        aria-label={uiText('conversationProjectionTurnActivity')}
                      >
                        {processGroups.map((group) =>
                          renderGroup(group, 'process', { parentDisclosureOpen: open }),
                        )}
                      </section>
                    )}
                  />
                </div>
              </Collapsible>
            )}
            {!showProcess &&
              (finalGroup || failureGroups.length === 0) &&
              (!liveNote || stateLabel !== undefined) && (
                <div className="agent-turn-summary agent-turn-summary-static" role="status">
                  {statusContent}
                </div>
              )}
            {finalGroup && (
              <div className="agent-turn-final">
                {renderGroup(finalGroup, 'result', { turnOutputs, turnDiff })}
              </div>
            )}
            {!finalGroup && turnOutputs}
            {!finalGroup && turnDiff}
            {liveNote && <ResponseStatus label={liveNote} />}
          </section>
        ),
      };
    };
    const busy =
      isLiveTurn(turnActivity) ||
      messages.some(
        (message) =>
          !message.executionUnconfirmed &&
          !(message.turnId === turnActivity?.turnId && turnActivity?.executionUnconfirmed) &&
          message.systemKind !== 'turn_timing' &&
          (!message.turnId || !terminalByTurn.get(message.turnId)?.turnTerminalStatus) &&
          (message.delivery === 'sending' ||
            ((message.role === 'assistant' ||
              message.role === 'tool' ||
              message.role === 'subagent' ||
              message.role === 'thinking' ||
              message.role === 'system') &&
              !message.settled)),
      );
    const entryFacts = (entry: (typeof entries)[number]) => {
      if (!historyEntryFacts || !traceTurns || loading) return;
      const { turnId } = entry;
      if (turnId && turnId === turnActivity?.turnId) return;
      const rows = entry.groups.flat();
      const terminal = turnId ? terminalByTurn.get(turnId)?.turnTerminalStatus : undefined;
      const final = turnId ? finalReplyByTurn.get(turnId) : undefined;
      if (turnId && !terminal && !final) return;
      if (
        !rows.length ||
        // A completed segment may hold the live reconnect for an automatic summary.
        rows.some(
          (row) =>
            row.delivery ||
            (row.modelReconnectTurnId && !row.settled) ||
            (!terminal && (!row.settled || row.tracePending)),
        )
      )
        return;

      const timing = turnId ? timingByTurn.get(turnId) : undefined;
      const keys = new Set<string>([`trace-turn:${entry.key}`]);
      if (turnId) keys.add(`turn:${turnId}:complete`);
      const sharedDisclosure = sharedTurnSummaries.get(entry.key)?.userProcess;
      if (sharedDisclosure) keys.add(sharedDisclosure.key);
      const related = rows.flatMap((row) =>
        row.role === 'tool' ? (children.get(row.id.slice(5)) ?? []) : [],
      );
      const groupMembers = rows.flatMap(
        (row) => groupedTools.get(row.presentationKey ?? row.id) ?? [],
      );
      for (const row of [...rows, ...related, ...groupMembers]) {
        const key = row.presentationKey ?? row.id;
        for (const id of [
          row.id,
          key,
          traceKey(row),
          `activity:${key}`,
          `activity-group:${row.presentationGroupId ?? key}`,
          ...(isComputerTraceStep(row) || row.toolName === 'browser_execute'
            ? [`activity-group:${key}`]
            : []),
        ])
          keys.add(id);
        for (const step of row.steps ?? []) keys.add(`subagent-step:${step.id}`);
        if (row.role === 'subagent')
          for (const tool of childTools.get(row.id.slice(9)) ?? []) keys.add(tool.id);
      }
      const messageSignature = (row: Message) =>
        savedMessageSignature(messageSignatures.current, row);
      const hostFacts = historyEntryFacts([...rows, ...groupMembers], turnId);
      const childRows = [...rows, ...related].filter((row) => row.role === 'subagent');
      return [
        diagnostics,
        showAllHistory,
        !!focusMessage,
        !!turnId && browserTasks.has(turnId),
        ...(turnId
          ? [...(browserTasks.get(turnId) ?? [])].flatMap((card) => [
              card.key,
              card.ended,
              ...card.history.map(messageSignature),
            ])
          : []),
        openFile,
        writeClipboardText,
        onOpenChildSession,
        rows.some((row) => row.agentResult || row.childBatchSummary)
          ? onOpenAgentResultChild
          : undefined,
        turnId,
        entry.conversationTurnId,
        entry.chainId,
        entry.continuation?.kind,
        entry.continuation?.kind === 'linked' ? entry.continuation.previousEntryKey : undefined,
        entry.intermediateReply,
        !!entry.conversationTurnId && lastByOwner.get(entry.conversationTurnId) === entry,
        !!entry.conversationTurnId && contiguousOwners.has(entry.conversationTurnId),
        entry.anchorWithinTurn,
        JSON.stringify(sharedTurnSummaries.get(entry.key)),
        chainLinkTargets.has(entry.key),
        terminal,
        !!turnId && turnsWithOutput.has(turnId),
        final?.id,
        timing?.turnStartedAtMs,
        timing?.turnFinishedAtMs,
        lastEntryByTurn.get(turnId ?? '') === entry,
        turnId && deferredTools?.turns.has(turnId),
        turnId && pendingTraceToolTurns?.has(turnId),
        !!turnId && inputTurns.has(turnId),
        missingEarlierHistory && !!turnId && !contiguousInputTurns.has(turnId),
        runningToolTurns.has(turnId ?? ''),
        thinkingTurns.has(turnId ?? ''),
        entry.groups.length,
        ...entry.groups.flatMap((group) => [group.length, ...group.map(messageSignature)]),
        related.length,
        ...related.map(messageSignature),
        groupMembers.length,
        ...groupMembers.map(messageSignature),
        childRows.length,
        ...childRows.flatMap((row) => {
          const id = row.id.slice(9);
          const tools = childTools.get(id) ?? [];
          return [childSessionIdsByTaskId?.get(id), tools.length, ...tools.map(messageSignature)];
        }),
        keys.size,
        ...[...keys].flatMap((key) => [key, expanded[key], restoredExpanded.current.has(key)]),
        ...hostFacts,
      ];
    };
    return {
      visibleEntries,
      entryFacts,
      renderEntry,
      browserTurnIds,
      empty: entries.length === 0 && awaitingOpeningTurn === undefined,
      busy,
    };
  }, [
    layout,
    completedToolActions,
    uiText,
    structure,
    browserTurnIds,
    messages,
    turnActivity,
    expanded,
    diagnostics,
    renderMessage,
    renderMessageContent,
    renderMessageAttachments,
    renderMessageActions,
    renderTurnDiff,
    renderTurnOutputs,
    renderTurnDetails,
    renderToolActivity,
    traceTurns,
    deferredTools,
    pendingTraceToolTurns,
    renderReasoning,
    renderReasoningPreview,
    historyEntryFacts,
    childSessionIdsByTaskId,
    onOpenChildSession,
    onOpenAgentResultChild,
    openFile,
    writeClipboardText,
    onToggle,
    jumpToTurnEntry,
    restoredMarkerSignature,
    loading,
    missingEarlierHistory,
    openingInputIds,
    windowHistory,
    showAllHistory,
    focusMessage,
    preserveReadingAnchor,
    traceContentId,
  ]);
  return { projection };
}
