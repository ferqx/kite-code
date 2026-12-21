import { Link01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Fragment, type ReactNode, useContext, useMemo } from 'react';
import { BrowserTaskCard, BrowserTasksContext } from '../BrowserTaskCard';
import { indexBrowserTasks } from '../browser-task-groups';
import {
  ConversationTrace,
  isComputerStep,
  isConversationTraceStep,
  isImageGenerationTool,
  isImageViewTool,
  isPlanReviewDocument,
  isStandaloneTraceTool,
  latestRunningTraceTool,
  traceInteractionTitle,
  traceKey,
} from '../ConversationTrace';
import { NativeButton } from '../components/ui/button';
import { Collapsible } from '../components/ui/collapsible';
import { DeferredProcessContent } from '../DeferredProcessContent';
import { GeneratedImageSwitcher } from '../GeneratedImageSwitcher';
import { useTranslation } from '../i18n';
import { cn } from '../lib/utils';
import { mcpLoginTraceOutcome } from '../mcp-login-presentation';
import { ToolActivity, toolTraceTitle } from '../ToolActivity';
import {
  completedBrowserTrace,
  computerTargetLabel,
  traceActionSummaries,
  usedBrowserLabel,
} from '../tool-activity-labels';
import type { Message } from '../types';
import { HistorySection } from './HistorySection';
import {
  AgentMailNotice,
  AgentResultNotice,
  agentSummaryTurnLabel,
  ConversationTraceSegment,
  formatTurnElapsed,
  isLiveTurn,
  isNavigationMessage,
  isOngoingTurn,
  isTurnFailure,
  isVisibleTool,
  MessageItem,
  processTurnId,
  type RetainedEntry,
  RunningTurnStatus,
  runningTurnLabel,
  type SharedTurnSummary,
  savedMessageSignature,
  TurnElapsed,
  TurnSummary,
  turnElapsedMilliseconds,
} from './messages';
import { SettledMessageView } from './SettledMessageView';
import { useConversationIndex } from './use-conversation-index';
import type { useConversationState } from './use-conversation-state';

export function useConversationProjection(
  conversationState: ReturnType<typeof useConversationState>,
) {
  const uiText = useTranslation('activity');
  const commonText = useTranslation('common');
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: Marker ref contents and the loading-driven restore lifecycle both invalidate the retained projection.
  const projection = useMemo(() => {
    const { byTurn: browserTasks, owner: browserOwner } = indexBrowserTasks(
      JSON.parse(browserTurnIds),
      messages,
      isOngoingTurn(turnActivity) ? turnActivity?.turnId : undefined,
    );
    const {
      visibleToolIds,
      askToolIds,
      timingByTurn,
      terminalByTurn,
      children,
      childTools,
      groupedTools,
    } = structure;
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
    const structural = (message: Message) =>
      (message.role === 'thinking' && !traceTurns) ||
      message.systemKind === 'turn_timing' ||
      message.systemKind === 'turn_terminal';
    const visible = new Set(
      messages.filter((message) => {
        if (structural(message)) return false;
        if (message.role !== 'tool' && message.presentation === 'hidden') return false;
        if (message.role === 'thinking') return !!message.turnId;
        if (renderMessage) return true;
        if (message.role === 'tool' && askToolIds.has(message.id.slice(5))) return false;
        if (message.role === 'system')
          return message.systemKind === 'ask' || message.settled || !!message.status;
        if (message.role === 'tool') return isVisibleTool(message);
        if (message.role === 'subagent')
          return !message.parentToolCallId || !visibleToolIds.has(message.parentToolCallId);
        return (
          !message.settled ||
          !!message.text ||
          (message.role === 'user' && !!message.hasAttachments)
        );
      }),
    );
    const visibleTurns = new Set([...visible].map(processTurnId).filter(Boolean));
    // Wait for the persisted notice before showing a live automatic summary.
    const resultOpeningTurns = new Set(
      [...visible]
        .filter((message) => message.systemKind === 'agent_result' && message.agentResultOpening)
        .map((message) => message.turnId)
        .filter(Boolean),
    );
    const summariesBeforeOpening = messages.filter(
      (message) =>
        traceTurns &&
        message.systemKind === 'turn_timing' &&
        message.agentReportContinuation &&
        message.conversationTurnId &&
        message.turnId &&
        !visibleTurns.has(message.turnId),
    );
    const hiddenSummaryTurns = new Set(summariesBeforeOpening.map((message) => message.turnId));
    const awaitingOpeningTurn =
      traceTurns &&
      turnActivity?.awaitingAgentResultOpening &&
      !resultOpeningTurns.has(turnActivity.turnId)
        ? turnActivity.turnId
        : undefined;
    const anchors = new Map<string, Message>();
    const turnBySubmission = new Map<string, string>();
    if (turnActivity?.presentationKey)
      turnBySubmission.set(turnActivity.presentationKey, turnActivity.turnId);
    for (const message of messages) {
      if (message.systemKind === 'turn_timing' && message.turnId && message.presentationKey)
        turnBySubmission.set(message.presentationKey, message.turnId);
      if (structural(message) && message.turnId && !anchors.has(message.turnId))
        anchors.set(message.turnId, message);
    }
    if (turnActivity && !anchors.has(turnActivity.turnId))
      anchors.set(turnActivity.turnId, {
        id: `activity-anchor:${turnActivity.turnId}`,
        turnId: turnActivity.turnId,
        role: 'system',
        systemKind: 'turn_timing',
        text: '',
        settled: ['completed', 'failed', 'cancelled'].includes(turnActivity.status),
      });
    // A pending original may have only its submission ID when the Run timing
    // arrives. Reserve the structural row for that exact input, not a neighbor.
    const inputTurn = (message: Message) =>
      message.role === 'user' && !message.inputKind
        ? (message.turnId ?? turnBySubmission.get(message.presentationKey ?? message.id))
        : undefined;
    const inputTurns = new Set([...visible].map(inputTurn).filter(Boolean));
    const contiguousInputTurns = openingInputIds?.size
      ? new Set(
          [...visible]
            .filter((message) => !openingInputIds.has(message.id))
            .map(inputTurn)
            .filter(Boolean),
        )
      : inputTurns;
    const anchoredTurns = new Set<string>();
    const preparationFor = (row: Message | undefined, input: Message | undefined) =>
      input?.role === 'user' &&
      row?.preparationWorktree?.commandId === (input.presentationKey ?? input.id);
    // A hidden-only Turn still needs its status in chronological position. Keep
    // one structural anchor only when no readable message already owns that Turn;
    // hidden reasoning must not split otherwise contiguous exploration tools.
    const shown: Message[] = [];
    for (const [index, message] of messages.entries()) {
      if (visible.has(message)) {
        shown.push(message);
        const previous = messages[index - 1];
        const turn = preparationFor(messages[index + 1], message)
          ? undefined
          : inputTurn(previous && preparationFor(message, previous) ? previous : message);
        const anchor = turn && anchors.get(turn);
        if (
          turn &&
          turn !== awaitingOpeningTurn &&
          anchor &&
          !visibleTurns.has(turn) &&
          !anchoredTurns.has(turn)
        ) {
          anchoredTurns.add(turn);
          shown.push(anchor);
        }
      } else if (
        structural(message) &&
        message.turnId &&
        (!missingEarlierHistory || message.role === 'thinking') &&
        message.turnId !== awaitingOpeningTurn &&
        !hiddenSummaryTurns.has(message.turnId) &&
        !inputTurns.has(message.turnId) &&
        !visibleTurns.has(message.turnId) &&
        !anchoredTurns.has(message.turnId)
      ) {
        anchoredTurns.add(message.turnId);
        shown.push(message);
      }
    }
    const runningToolTurns = new Set<string>();
    const thinkingTurns = new Set<string>();
    const continuationParents = new Map<string, { parent: string; agentReport?: true }>();
    const conversationTurnsBySummaryRun = new Map<string, string | null>();
    for (const message of messages) {
      if (!message.turnId) continue;
      if (
        traceTurns &&
        message.conversationTurnId !== undefined &&
        (message.agentResultOpening || message.agentReportContinuation)
      )
        conversationTurnsBySummaryRun.set(message.turnId, message.conversationTurnId);
      if (traceTurns && message.turnContinuationOf && !resultOpeningTurns.has(message.turnId))
        continuationParents.set(message.turnId, {
          parent: message.turnContinuationOf,
          agentReport: message.agentReportContinuation,
        });
      // An earlier interrupted Model prefix does not own the current attempt's
      // phase. Ordered model messages supersede that Turn's older thought marker.
      if (message.role === 'assistant' || message.role === 'thinking') {
        if (message.role === 'thinking' && !message.settled) thinkingTurns.add(message.turnId);
        else thinkingTurns.delete(message.turnId);
      }
      if (message.settled) continue;
      if (message.role === 'tool') runningToolTurns.add(message.turnId);
    }
    const finalReplyByTurn = new Map<string, Message>();
    const turnEntryKey = (turnId: string) => {
      const submission =
        timingByTurn.get(turnId)?.presentationKey ??
        (turnActivity?.turnId === turnId ? turnActivity.presentationKey : undefined);
      return submission ? `turn:submission:${JSON.stringify(submission)}` : `turn:${turnId}`;
    };
    const detailedFailureTurns = new Set<string>();
    for (const message of shown) {
      if (message.turnId && (isTurnFailure(message) || message.modelConnectionFailure))
        detailedFailureTurns.add(message.turnId);
      if (
        message.role === 'assistant' &&
        message.turnId &&
        message.settled &&
        message.finalReply &&
        (message.text || message.copyText)
      ) {
        finalReplyByTurn.set(message.turnId, message);
      }
    }
    const assistantTurnCopies = new Map(
      [...finalReplyByTurn.values()].map((message) => [
        message.id,
        message.copyText === null ? '' : (message.copyText ?? message.text),
      ]),
    );
    // Contiguous tools share one activity regardless of definition or result
    // metadata. A readable message or different Turn starts another activity.
    const groups: Message[][] = [];
    for (const message of shown) {
      const previous = groups.at(-1);
      const first = previous?.[0];
      if (
        !renderMessage &&
        message.role === 'tool' &&
        first?.role === 'tool' &&
        first.turnId === message.turnId &&
        (!traceTurns ||
          (renderToolActivity &&
            message.turnId &&
            !first.tracePending &&
            !message.tracePending &&
            first.toolName === 'spawn_agent' &&
            message.toolName === 'spawn_agent' &&
            first.presentationGroupId === message.presentationGroupId))
      )
        previous!.push(message);
      else groups.push([message]);
    }
    // Exact Turn identities bound a process. Unscoped non-user messages between
    // two parts of that same Turn stay in their original order inside it.
    const entries: {
      key: string;
      turnId?: string;
      conversationTurnId?: string;
      groups: Message[][];
      continuation?: { kind: 'agent_summary' } | { kind: 'linked'; previousEntryKey?: string };
      chainId?: string;
      intermediateReply?: boolean;
      anchorWithinTurn?: boolean;
    }[] = [];
    const seenTurnIds = new Set<string>();
    const conversationTurnsByUserRun = new Map<string, string>();
    const unscoped: Message[][] = [];
    const flushUnscoped = () => {
      for (const group of unscoped)
        entries.push({ key: group[0]!.presentationKey ?? group[0]!.id, groups: [group] });
      unscoped.length = 0;
    };
    for (const group of groups) {
      const message = group[0]!;
      // Keep preparation activities, unlinked receipts and documents separate from Run traces.
      if (
        message.preparationWorktree ||
        (message.systemKind === 'agent_result' &&
          !(
            traceTurns &&
            message.turnId &&
            (message.turnContinuationOf || message.agentResultOpening)
          )) ||
        (traceTurns && isPlanReviewDocument(message))
      ) {
        flushUnscoped();
        entries.push({ key: message.presentationKey ?? message.id, groups: [group] });
        continue;
      }
      const turnId = processTurnId(message);
      if (!turnId && message.role !== 'user') {
        unscoped.push(group);
        continue;
      }
      const previous = entries.at(-1);
      if (turnId && previous?.turnId === turnId) {
        previous.groups.push(...unscoped, group);
        unscoped.length = 0;
        continue;
      }
      flushUnscoped();
      const conversationTurnId = turnId
        ? (conversationTurnsBySummaryRun.get(turnId) ?? conversationTurnsByUserRun.get(turnId))
        : isNavigationMessage(message) &&
            message.settled &&
            !message.delivery &&
            !message.pendingSave
          ? message.conversationTurnId
          : undefined;
      const userRun = !turnId && conversationTurnId ? inputTurn(message) : undefined;
      if (userRun && conversationTurnId)
        conversationTurnsByUserRun.set(userRun, conversationTurnId);
      entries.push({
        key: turnId
          ? seenTurnIds.has(turnId)
            ? `${turnEntryKey(turnId)}:after:${message.presentationKey ?? message.id}`
            : turnEntryKey(turnId)
          : (message.presentationKey ?? message.id),
        turnId,
        conversationTurnId: conversationTurnId ?? undefined,
        groups: [group],
      });
      if (turnId) seenTurnIds.add(turnId);
    }
    flushUnscoped();
    if (
      turnActivity &&
      turnActivity.turnId !== awaitingOpeningTurn &&
      !hiddenSummaryTurns.has(turnActivity.turnId) &&
      (isOngoingTurn(turnActivity) || turnActivity.status === 'cancelled') &&
      !seenTurnIds.has(turnActivity.turnId)
    ) {
      entries.push({
        key: turnEntryKey(turnActivity.turnId),
        turnId: turnActivity.turnId,
        conversationTurnId:
          conversationTurnsBySummaryRun.get(turnActivity.turnId) ??
          conversationTurnsByUserRun.get(turnActivity.turnId),
        groups: [],
      });
    }
    const lastEntryByTurn = new Map<string, (typeof entries)[number]>();
    const lastByOwner = new Map<string, (typeof entries)[number]>();
    for (const entry of entries) {
      if (!entry.turnId) continue;
      lastEntryByTurn.set(entry.turnId, entry);
      if (entry.conversationTurnId) lastByOwner.set(entry.conversationTurnId, entry);
    }
    const contiguousOwners = new Set(
      [...conversationTurnsByUserRun]
        .filter(([run]) => contiguousInputTurns.has(run))
        .map(([, owner]) => owner),
    );
    const chainLinkTargets = new Set<string>();
    const visibleEntries: (typeof entries)[] = [];
    if (continuationParents.size || resultOpeningTurns.size || conversationTurnsBySummaryRun.size) {
      const chainByTurn = new Map<string, string>();
      const lastEntryByChain = new Map<string, (typeof entries)[number]>();
      let previousTurnEntry: (typeof entries)[number] | undefined;
      let latestUserInput: number | undefined;
      let latestUserTurnId: string | undefined;
      let latestUserReply: number | undefined;
      for (const [index, entry] of entries.entries()) {
        if (!entry.turnId) {
          const message = entry.groups[0]?.[0];
          if (message && isNavigationMessage(message)) {
            previousTurnEntry = undefined;
            if (message.settled && !message.delivery && !message.pendingSave) {
              latestUserInput = visibleEntries.length;
              latestUserTurnId = inputTurn(message);
              latestUserReply = undefined;
            }
          }
          visibleEntries.push([entry]);
          continue;
        }
        const continuation = continuationParents.get(entry.turnId);
        const parent = continuation?.parent;
        const chainId = parent ? (chainByTurn.get(parent) ?? parent) : entry.turnId;
        chainByTurn.set(entry.turnId, chainId);
        let appended = false;
        if (
          resultOpeningTurns.has(entry.turnId) ||
          continuation?.agentReport ||
          conversationTurnsBySummaryRun.has(entry.turnId)
        ) {
          entry.continuation = { kind: 'agent_summary' };
          const tailIndex = visibleEntries.length - 1;
          const tail = visibleEntries[tailIndex];
          // An intervening row keeps its chronological position and focus.
          // Only old histories without a saved owner use visual adjacency.
          const joinsTail = conversationTurnsBySummaryRun.has(entry.turnId)
            ? !!entry.conversationTurnId &&
              tail?.[0]?.conversationTurnId === entry.conversationTurnId
            : (latestUserReply ?? latestUserInput) === tailIndex;
          if (tail && joinsTail) {
            const sections = tail;
            const first = sections[0]!;
            if (first.turnId) first.anchorWithinTurn = entry.anchorWithinTurn = true;
            sections.push(entry);
            appended = true;
          }
        } else if (parent) {
          const last = lastEntryByChain.get(chainId);
          const previousEntryKey = last !== previousTurnEntry ? last?.key : undefined;
          entry.chainId = chainId;
          entry.continuation = { kind: 'linked', previousEntryKey };
          if (previousEntryKey) chainLinkTargets.add(previousEntryKey);
          if (last && last.turnId !== entry.turnId && last === entries[index - 1]) {
            const visibleEntry = visibleEntries.at(-1)!;
            visibleEntry.push(entry);
            last.intermediateReply = true;
            last.anchorWithinTurn = entry.anchorWithinTurn = true;
            appended = true;
          }
        }
        if (!appended) {
          if (entry.continuation?.kind !== 'agent_summary' && latestUserTurnId === entry.turnId)
            latestUserReply ??= visibleEntries.length;
          visibleEntries.push([entry]);
        }
        lastEntryByChain.set(chainId, entry);
        previousTurnEntry = entry;
      }
    } else for (const entry of entries) visibleEntries.push([entry]);
    const summaryReplacesReply = (runId: string) => {
      const terminal = terminalByTurn.get(runId)?.turnTerminalStatus;
      return terminal === undefined || terminal === 'completed';
    };
    const lastFinalEntryByConversationTurn = new Map<string, (typeof entries)[number]>();
    for (const entry of entries) {
      if (!entry.turnId || !entry.conversationTurnId) continue;
      if (entry.continuation?.kind === 'agent_summary') {
        if (!summaryReplacesReply(entry.turnId)) continue;
        const previous = lastFinalEntryByConversationTurn.get(entry.conversationTurnId);
        if (previous && previous.turnId !== entry.turnId) previous.intermediateReply = true;
      }
      const reply = finalReplyByTurn.get(entry.turnId);
      if (reply && entry.groups.some(([message]) => message?.id === reply.id))
        lastFinalEntryByConversationTurn.set(entry.conversationTurnId, entry);
    }
    // The accepted Run can be observed before the result notice and its reply.
    // Retire the previous footer without creating a visible empty segment.
    for (const summary of summariesBeforeOpening) {
      if (!summaryReplacesReply(summary.turnId!)) continue;
      const previous = lastFinalEntryByConversationTurn.get(summary.conversationTurnId!);
      if (!previous?.turnId) continue;
      const previousStart = timingByTurn.get(previous.turnId)?.turnStartedAtMs;
      if (previousStart === undefined || (summary.turnStartedAtMs ?? 0) >= previousStart)
        previous.intermediateReply = true;
    }
    // A visible Turn can contain several sequential Runtime Runs. Its header
    // describes their current owner, while each Run keeps its own disclosure.
    const sharedTurnSummaries = new Map<
      string,
      { showHeader: boolean; summary?: SharedTurnSummary }
    >();
    for (const visibleEntry of visibleEntries) {
      // An automatic summary keeps its own process and timer.
      const sections = visibleEntry.filter(
        (section) => section.turnId && section.continuation?.kind !== 'agent_summary',
      );
      if (sections.length <= 1) continue;
      const last = sections.at(-1)!;
      const runId = last.turnId!;
      const current =
        lastEntryByTurn.get(runId) === last && turnActivity?.turnId === runId
          ? turnActivity
          : undefined;
      const timing = timingByTurn.get(runId);
      const terminal = terminalByTurn.get(runId)?.turnTerminalStatus;
      let summary: SharedTurnSummary | undefined;
      if (!terminal && current && !current.executionUnconfirmed) {
        if (
          current.status === 'running' &&
          !current.hideRunningStatus &&
          !current.waitingForAgents &&
          (!current.unavailable || timing?.turnStartedAtMs !== undefined)
        )
          summary = {
            kind: 'running',
            startedAtMs:
              current.responsePhase === 'reconnecting' ? undefined : timing?.turnStartedAtMs,
            timerUntilMs: current.timerUntilMs,
            label: current.automaticAgentSummary ? agentSummaryTurnLabel() : runningTurnLabel(),
          };
        else if (current.status === 'waiting' && !runningToolTurns.has(runId))
          summary = { kind: 'notice', key: 'waiting' };
        else if (current.status === 'cancelling') summary = { kind: 'notice', key: 'stopping' };
        else if (current.status === 'queued') summary = { kind: 'notice', key: 'pending' };
        else if (current.status === 'recovery_required')
          summary = { kind: 'notice', key: 'recoveryRequired' };
      }
      if (!summary && (terminal || (!isOngoingTurn(current) && finalReplyByTurn.has(runId)))) {
        const completedRuns = new Set(sections.map((section) => section.turnId!));
        let duration: number | undefined = 0;
        for (const id of completedRuns) {
          const times = timingByTurn.get(id);
          const interval = turnElapsedMilliseconds(times?.turnStartedAtMs, times?.turnFinishedAtMs);
          if (interval === undefined) {
            duration = undefined;
            break;
          }
          duration += interval;
        }
        summary = { kind: 'elapsed', duration };
      }
      // Keep live summary progress with the new reply; elapsed history keeps
      // one header for the whole visible chain.
      const header =
        current?.automaticAgentSummary && summary?.kind !== 'elapsed' ? last : sections[0];
      for (const section of sections)
        sharedTurnSummaries.set(section.key, { showHeader: section === header, summary });
    }
    const renderGroup = (
      group: Message[],
      placement: 'standalone' | 'process' | 'result' | 'trace' = 'standalone',
      {
        traceSummaryTitle,
        parentDisclosureOpen = true,
        defaultImageOpen,
        showReplyMetadata = true,
        turnDiff,
        turnOutputs,
      }: {
        traceSummaryTitle?: string;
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
            </article>
          </div>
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
                directTraceDetails: false,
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
      return message.role === 'tool' ? (
        <ToolActivity
          key={activityKey}
          messages={group}
          aggregate={aggregate}
          inTrace={inTrace}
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
            turnDiff={turnDiff}
            turnOutputs={turnOutputs}
            message={childWithUniqueSteps(message)}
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
      const activity = turnActivity?.turnId === entry.turnId ? turnActivity : undefined;
      const timing = timingByTurn.get(entry.turnId);
      const terminal = terminalByTurn.get(entry.turnId);
      const terminalStatus = terminal?.turnTerminalStatus;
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
      const responding =
        lastTurnEntry &&
        !terminalStatus &&
        !processGroups.some((group) =>
          group.some((message) => message.systemKind === 'model_connection' && !message.settled),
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
      const turnDiff =
        lastTurnEntry &&
        ended &&
        !entry.intermediateReply &&
        (!entry.conversationTurnId || lastByOwner.get(entry.conversationTurnId) === entry) &&
        !retainingReply &&
        !pendingTraceToolTurns?.has(entry.turnId) &&
        (!missingEarlierHistory ||
          contiguousInputTurns.has(entry.turnId) ||
          (!!entry.conversationTurnId && contiguousOwners.has(entry.conversationTurnId))) &&
        renderTurnDiff?.(entry.turnId, entry.conversationTurnId);
      const turnOutputs =
        ((finalGroup && finalGroup[0]?.id === finalReplyByTurn.get(entry.turnId)?.id) ||
          (!finalReplyByTurn.has(entry.turnId) &&
            lastTurnEntry &&
            (ended || failureGroups.length > 0))) &&
        renderTurnOutputs?.({
          turnId: entry.turnId,
          finalMessageId: finalGroup?.[0]?.id,
          terminalStatus,
        });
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
            content: <Fragment key={entry.key}>{turnOutputs}</Fragment>,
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
          (!activity || activity.unavailable);
        const awaitingReplyReceipt =
          awaitingActivity && !!liveReplyKey && previousProcess?.liveReply?.key === liveReplyKey;
        const retainProcess =
          ongoing || awaitingReplyReceipt || (awaitingActivity && previousProcess?.liveProcess);
        const holdReplyHeader = awaitingReplyReceipt && previousProcess?.liveReply?.headerVisible;
        const showElapsed = lastTurnEntry && ended && (!sealed || finishedDuration !== undefined);
        const shared = sharedTurnSummaries.get(entry.key);
        const sharedHeader = shared?.showHeader ? shared.summary : undefined;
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
          ((!showElapsed || completed) && lastMessage?.role === 'assistant'
            ? lastMessage
            : undefined);
        const hasBrowserTask = browserTasks.has(entry.turnId);
        const cards = [...(browserTasks.get(entry.turnId) ?? [])];
        const firstActions = new Map(
          cards.map((card) => [card, card.steps.find((step) => visible.has(step))]),
        );
        // The card separates the traces on its two sides. Later actions update
        // that card without interrupting consecutive visible reasoning steps.
        type Block = Message[] | { browser: Message | undefined; card?: (typeof cards)[number] };
        const blocks: Block[] = [];
        let browserUpdate: Message | undefined;
        let computerSteps: Message[] | undefined;
        for (const group of processGroups) {
          const message = group[0]!;
          // As with browser actions, intermediate reasoning keeps its own place
          // without splitting successive operations on the same application.
          const computer = isComputerStep(message);
          // A parallel read can settle on either side of the first application
          // action. Keep its own row without splitting the application group.
          const completedRead = group.every(
            (row) =>
              row.role === 'tool' &&
              row.toolName === 'read_file' &&
              row.status === 'completed' &&
              row.settled &&
              !row.approval &&
              !row.executionUnconfirmed &&
              row.dispatchCommitted !== false,
          );
          if (!computer && !completedRead && message.role !== 'thinking' && !message.tracePending)
            computerSteps = undefined;
          const card = browserOwner.get(message.id);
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
            computerSteps.push(...group);
            continue;
          }
          const previous = blocks.at(-1);
          if (
            Array.isArray(previous) &&
            previous[0] &&
            ((isConversationTraceStep(message) &&
              isConversationTraceStep(previous[0]) &&
              !isComputerStep(previous[0])) ||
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
            message.role !== 'assistant' &&
            message.systemKind !== 'model_connection' &&
            !isImageGenerationTool(message) &&
            !isComputerStep(message);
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
        const hasProcess =
          !agentSummaryContinuation &&
          lastTurnEntry &&
          (sealed || showElapsed || retainProcess) &&
          segments.some((segment) => segment.collapsible);
        const canToggleProcess = hasProcess && !unsuccessful;
        const pendingChildren = blocks.some(
          (block) => Array.isArray(block) && block[0]?.agentWorkPending,
        );
        const open =
          unsuccessful ||
          (expanded[turnKey] ?? (pendingChildren || (previousProcess?.open ?? ongoing)));
        if (!agentSummaryContinuation && lastTurnEntry) {
          if (showElapsed || retainProcess)
            traceProcesses.set(turnKey, {
              open,
              liveProcess: !!(hasProcess && retainProcess),
              ...(liveReplyKey && !unsuccessful && (ongoing || awaitingReplyReceipt)
                ? {
                    liveReply: {
                      key: liveReplyKey,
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
        const statusContent = showRunning ? (
          <RunningTurnStatus
            startedAtMs={
              sharedHeader?.kind === 'running'
                ? sharedHeader.startedAtMs
                : activity?.responsePhase === 'reconnecting'
                  ? undefined
                  : timing?.turnStartedAtMs
            }
            timerUntilMs={
              sharedHeader?.kind === 'running' ? sharedHeader.timerUntilMs : activity?.timerUntilMs
            }
            label={processLabel}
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
          // The live tail and its saved reply use the same action space.
          const reserveReplyActions =
            showReply &&
            lastTurnEntry &&
            !renderMessage &&
            !unsuccessful &&
            (ongoing || completed || awaitingReplyReceipt) &&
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
                      (!agentSummaryContinuation ||
                        (message === finalGroup?.[0] && !!assistantTurnCopies.get(message.id))),
                    turnDiff: message.id === finalGroup?.[0]?.id ? turnDiff : undefined,
                    turnOutputs: message.id === finalGroup?.[0]?.id ? turnOutputs : undefined,
                  })
                }
              />
            </div>
          );
        };
        const renderBlock = (block: Block, index: number) => {
          if (!Array.isArray(block)) {
            const { card } = block;
            if (!card) return null;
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
                cancelling={activity?.status === 'cancelling'}
                ended={
                  !awaitingReceipt &&
                  (card.ended || !!sealed || timing?.turnFinishedAtMs !== undefined)
                }
                outcome={awaitingReceipt ? undefined : outcome}
              />
            );
          }
          const first = block[0]!;
          if (isImageGenerationTool(first))
            return (
              <GeneratedImageSwitcher
                key={first.presentationKey ?? first.id}
                messages={block}
                render={(image) => renderGroup([image], 'process')}
              />
            );
          if (!isConversationTraceStep(first)) return renderBody(block, first === reply);
          const steps = block.filter((item) => !item.tracePending);
          const tools = steps.filter((item) => item.role === 'tool');
          const currentTrace =
            ongoing && !ended && lastTurnEntry && !reply && index === blocks.length - 1;
          const interaction = turnActive ? traceInteractionTitle(tools) : undefined;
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
          const browserSummary =
            !interaction &&
            (headingTool
              ? headingTool.toolName === 'browser_execute'
              : !hasBrowserTask && !activeReasoning && completedBrowserTrace(tools));
          const computer = isComputerStep(first);
          const summary = computer
            ? [commonText('computerControl'), computerTargetLabel(first.target)].join(' · ')
            : (mcpLoginTraceOutcome(tools, interaction) ??
              (headingTool
                ? toolTraceTitle(headingTool)
                : activeReasoning
                  ? uiText('thinking')
                  : tools.length
                    ? browserSummary
                      ? usedBrowserLabel()
                      : completedToolActions(tools) || uiText('toolExecution')
                    : uiText('thought')));
          const boundary = precedingMessage(index);
          const id = computer
            ? `activity-group:${first.presentationKey ?? first.id}`
            : boundary
              ? traceKey(boundary)
              : `trace-turn:${entry.key}`;
          const running = !interaction && (!!runningTool || !!activeReasoning);
          const showProgress =
            !agentWaitLabel &&
            (running ||
              (!interaction && currentTrace && turnActive && activity?.status === 'running'));
          if ((computer || !hasProcess || open) && expanded[id] === true) trackOpen(id);
          return (
            <ConversationTrace
              key={id}
              id={id}
              steps={steps}
              label={summary}
              browserSummary={browserSummary}
              running={running}
              showProgress={computer ? !!runningTool : showProgress}
              activeReasoning={activeReasoning}
              interactionTitle={interaction}
              summarizeTools={completedSummary}
              processOpen={computer || !hasProcess || open}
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
                renderGroup(
                  [
                    steps.length === 1 && !item.settled && activity?.executionUnconfirmed
                      ? { ...item, executionUnconfirmed: true }
                      : item,
                  ],
                  'trace',
                  { parentDisclosureOpen, traceSummaryTitle },
                )
              }
              renderReasoning={renderReasoning}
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
        const process = canToggleProcess ? (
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
        const content = segments.flatMap(
          ({ start, blocks: section, collapsible }, segmentIndex) => {
            // Historical tools in the first page can belong to a block whose
            // beginning or classification is still being read. Keep prose readable.
            const renderSection = () =>
              collapsible && traceLayoutPending
                ? null
                : section.map((block, index) => renderBlock(block, start + index));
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
              open={hasProcess && open}
              onOpenChange={canToggleProcess ? (next) => onTraceToggle(turnKey, next) : undefined}
              className={cn('conversation-trace-turn', hasProcess && 'agent-turn-process')}
              data-conversation-entry-key={
                preserveReadingAnchor && entry.anchorWithinTurn ? entry.key : undefined
              }
              data-conversation-turn-entry={chainLinkTarget ? entry.key : undefined}
              data-conversation-turn-id={entry.conversationTurnId}
              data-conversation-turn-continuation={entry.continuation ? true : undefined}
              data-intermediate-reply={entry.intermediateReply || undefined}
              tabIndex={chainLinkTarget ? -1 : undefined}
              data-instant-open={
                (hasProcess &&
                  (unsuccessful ||
                    ((retainProcess || pendingChildren) && expanded[turnKey] === undefined))) ||
                undefined
              }
              data-restored-expanded={
                (hasProcess && restoredExpanded.current.has(turnKey)) || undefined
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
              {separateWaitingLabel && !waitingInSummary && (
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
      const liveNote = responding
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
                {renderGroup(finalGroup, 'result', { turnOutputs })}
              </div>
            )}
            {!finalGroup && turnOutputs}
            {liveNote && (
              <small className="response-status" role="status">
                <span className="inline-block motion-safe:shimmer shimmer-duration-1500">
                  {liveNote}
                </span>
              </small>
            )}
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
        rows.some((row) => row.delivery || (!terminal && (!row.settled || row.tracePending)))
      )
        return;

      const timing = turnId ? timingByTurn.get(turnId) : undefined;
      const keys = new Set<string>([`trace-turn:${entry.key}`]);
      if (turnId) keys.add(`turn:${turnId}:complete`);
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
          ...(isComputerStep(row) ? [`activity-group:${key}`] : []),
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
        rows.some((row) => row.agentResult) ? onOpenAgentResultChild : undefined,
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
