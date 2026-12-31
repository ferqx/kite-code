import { useLayoutEffect, useMemo, useRef } from 'react';
import { indexBrowserTasks } from '../browser-task-groups';
import {
  isComputerTraceStep,
  isImageGenerationTool,
  isPlanReviewDocument,
} from '../ConversationTrace';
import type { Message } from '../types';
import {
  agentSummaryTurnLabel,
  isNavigationMessage,
  isOngoingTurn,
  isTurnFailure,
  isVisibleTool,
  processTurnId,
  runningTurnLabel,
  type SharedTurnSummary,
  turnElapsedMilliseconds,
} from './messages';
import type { useConversationIndex } from './use-conversation-index';
import type { useConversationState } from './use-conversation-state';

// Keep structure independent of renderer closures and control eligibility.
export function useConversationRows(
  state: ReturnType<typeof useConversationState>,
  structure: ReturnType<typeof useConversationIndex>,
  browserTurnIds: string,
) {
  const {
    traceTurns,
    openingInputIds,
    missingEarlierHistory,
    deferredTools,
    pendingTraceToolTurns,
  } = state;
  const renderMessage = !!state.renderMessage,
    renderToolActivity = !!state.renderToolActivity;
  const prior = useRef<typeof state.messages | undefined>(undefined);
  const old = prior.current;
  const messages =
    old &&
    old.length === state.messages.length &&
    state.messages.every((message, index) => message === old[index])
      ? old
      : state.messages;
  useLayoutEffect(() => {
    prior.current = messages;
  }, [messages]);
  const agentLabel = agentSummaryTurnLabel(),
    runLabel = runningTurnLabel();
  const savedActivity = useRef(state.turnActivity);
  const turnActivity =
    JSON.stringify(savedActivity.current) === JSON.stringify(state.turnActivity)
      ? savedActivity.current
      : state.turnActivity;
  useLayoutEffect(() => {
    savedActivity.current = turnActivity;
  }, [turnActivity]);
  return useMemo(() => {
    const { byTurn: browserTasks, owner: browserOwner } = indexBrowserTasks(
      JSON.parse(browserTurnIds),
      messages,
      isOngoingTurn(turnActivity) ? turnActivity?.turnId : undefined,
    );
    const { visibleToolIds, askToolIds, timingByTurn, terminalByTurn } = structure;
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
          (message.role === 'assistant' && !!message.hasOutputBody) ||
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
    const turnsWithOutput = new Set<string>();
    for (const message of shown) {
      if (message.turnId && (isTurnFailure(message) || message.modelConnectionFailure))
        detailedFailureTurns.add(message.turnId);
      // A status, retry or error notice can be visible before any actual output.
      // Count the whole Run, including earlier sections separated by guidance.
      if (
        traceTurns &&
        message.turnId &&
        visible.has(message) &&
        message.role !== 'user' &&
        !message.tracePending &&
        !isTurnFailure(message) &&
        message.systemKind !== 'model_connection' &&
        (message.role !== 'assistant' ||
          message.text.trim() ||
          message.hasOutputBody ||
          message.hasAttachments)
      )
        turnsWithOutput.add(message.turnId);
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
        message.systemKind === 'child_batch_summary' ||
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
      for (const [index, entry] of entries.entries()) {
        if (!entry.turnId) {
          const message = entry.groups[0]?.[0];
          if (message && isNavigationMessage(message)) previousTurnEntry = undefined;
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
          const tail = visibleEntries.at(-1);
          // Keep each summary in its recorded position. Only a proven owner can join a turn.
          if (
            tail &&
            entry.conversationTurnId &&
            tail[0]?.conversationTurnId === entry.conversationTurnId
          ) {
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
        if (!appended) visibleEntries.push([entry]);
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
      {
        showHeader: boolean;
        summary?: SharedTurnSummary;
        userProcess?: {
          key: string;
          ongoing: boolean;
          unsuccessful: boolean;
          collapsible: boolean;
        };
      }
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
      // A user-triggered continuation is a physical Run boundary, not a new
      // conversational process. Keep the old receipts and stop boundary, but
      // use one disclosure and one active-time counter for the contiguous chain.
      const userContinuation = sections
        .slice(1)
        .every((section) => timingByTurn.get(section.turnId!)?.userRunContinuation);
      const userProcess = userContinuation
        ? {
            key: `turn:${sections[0]!.turnId}:complete`,
            ongoing: isOngoingTurn(current),
            unsuccessful:
              terminal === 'failed' || terminal === 'cancelled' || terminal === 'aborted',
            collapsible: sections.some(
              (section) =>
                (section.intermediateReply &&
                  terminalByTurn.get(section.turnId!)?.turnTerminalStatus === 'cancelled' &&
                  !terminalByTurn.get(section.turnId!)?.suppressStopNotice &&
                  !browserTasks.has(section.turnId!)) ||
                deferredTools?.turns.has(section.turnId!) ||
                pendingTraceToolTurns?.has(section.turnId!) ||
                section.groups.some(
                  ([message]) =>
                    !!message &&
                    !structural(message) &&
                    !message.tracePending &&
                    (message.role !== 'assistant' || message.interruptedReplyInActivity === true) &&
                    message.systemKind !== 'model_connection' &&
                    !isImageGenerationTool(message) &&
                    !isComputerTraceStep(message) &&
                    !browserOwner.has(message.id),
                ),
            ),
          }
        : undefined;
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
            label: current.automaticAgentSummary ? agentLabel : runLabel,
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
        if (
          !terminal ||
          terminal === 'completed' ||
          sections.some((s) => turnsWithOutput.has(s.turnId!))
        )
          summary = { kind: 'elapsed', duration };
      }
      if (userProcess && summary?.kind === 'running' && summary.startedAtMs !== undefined) {
        // Exclude the time spent stopped, while preserving elapsed active work.
        let priorDuration = 0;
        for (const id of new Set(sections.slice(0, -1).map((section) => section.turnId!))) {
          if (id === runId) continue;
          const times = timingByTurn.get(id);
          const interval = turnElapsedMilliseconds(times?.turnStartedAtMs, times?.turnFinishedAtMs);
          if (interval === undefined) {
            priorDuration = 0;
            break;
          }
          priorDuration += interval;
        }
        summary = { ...summary, startedAtMs: summary.startedAtMs - priorDuration };
      }
      // Keep live summary progress with the new reply; elapsed history keeps
      // one header for the whole visible chain.
      const header =
        current?.automaticAgentSummary && summary?.kind !== 'elapsed' ? last : sections[0];
      for (const section of sections)
        sharedTurnSummaries.set(section.key, {
          showHeader: section === header,
          summary,
          userProcess,
        });
    }
    return {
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
    };
  }, [
    agentLabel,
    runLabel,
    structure,
    browserTurnIds,
    messages,
    turnActivity,
    traceTurns,
    renderMessage,
    renderToolActivity,
    openingInputIds,
    missingEarlierHistory,
    deferredTools,
    pendingTraceToolTurns,
  ]);
}
