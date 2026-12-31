import type { Message } from '@kite-ai/client';
import { completeRunReplies } from '@kite-ai/ui';
import type { Message as DesktopMessage, TurnActivity } from '@kite-ai/ui/desktop';
import { displayText, supersededInterruptedReplies } from '@kite-ai/ui/desktop/messages';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { NativeBridge, NativeResult, NativeSelection } from './native-bridge';
import { compressionFailureReason } from './native-compression-status';
import { historyBudget } from './native-history-budget';
import { onlyReplyTextChanged } from './native-history-display';
import { nativeImageFailure } from './native-image-failure';
import { modelReconnectInProgress, nativeModelConnections } from './native-model-connections';
import {
  desktopMessages,
  isContextOptimization,
  nativeReasoningSource,
} from './native-presentation';
import { nativeReadDeadline } from './native-read-deadline';
import {
  authorizationApproval,
  desktopToolMessage,
  desktopToolPresentation,
  nativeShellInputPresentation,
  nativeToolPresentationKey,
  PLAN_PROGRESS_TOOL,
} from './native-tool-messages';
import {
  isRunModel,
  mcpSnapshotLabel,
  type NativeRunFact,
  type NativeToolExecution,
  type NativeToolMessageFact,
  nativeRunFact,
  nativeShellJobMatches,
  nativeShellJobProgress,
  nativeShellJobSettlement,
  presentableRun,
} from './tool-messages-bridge';

function nativeInputTurnId(
  commandId: string,
  scope: { storeId: string; sessionId: string; targetRunId?: string },
  selection: NativeSelection | undefined,
) {
  if (selection?.storeId !== scope.storeId || selection.session.id !== scope.sessionId)
    return undefined;
  const run = selection.runs.find(
    (run) =>
      run.originStoreId === scope.storeId &&
      run.sessionId === scope.sessionId &&
      (run.originCommandId === commandId || run.id === scope.targetRunId),
  );
  return run ? JSON.stringify(['native-run', scope.storeId, scope.sessionId, run.id]) : undefined;
}

/** Preserve the submitted intent until its exact persisted Message takes over. */
export function nativePendingInputMessage(
  id: string,
  input: { storeId: string; sessionId: string; targetRunId?: string; kind: string; text: string },
  phase: 'sending' | 'accepted' | 'failed' | 'unknown',
  selection: NativeSelection | undefined,
): DesktopMessage {
  const turnId = nativeInputTurnId(id, input, selection);
  return {
    id,
    ...(turnId ? { turnId } : {}),
    ...(turnId && input.kind === 'input.steer' && phase !== 'failed' && phase !== 'unknown'
      ? { inputKind: 'input.steer' as const }
      : {}),
    role: 'user',
    text: input.text,
    settled: phase === 'accepted',
    copyText: null,
    delivery: phase === 'accepted' ? undefined : phase,
    pendingSave: true,
  };
}

/** Read admitted Run facts without replacing a sealed Fork/Include boundary with later source state. */
export function useNativeRuns({
  bridge,
  generation,
  selection,
  historyEpoch,
  messages,
  observationRevision,
  suspended = false,
  executionRuns,
  windowRuns,
}: {
  bridge?: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  historyEpoch: number;
  messages: readonly Message[];
  observationRevision: number;
  suspended?: boolean;
  /** Independently observed bounded execution facts; never enables the body reader. */
  executionRuns?: NativeSelection['runs'];
  windowRuns?: readonly NativeRunFact[];
}) {
  const storeId = selection?.storeId,
    sessionId = selection?.session.id,
    workspaceId = selection?.session.workspaceId,
    viewSelection = selection?.viewSelection ?? selection?.viewGeneration;
  const scope = JSON.stringify([generation, storeId, sessionId, viewSelection, historyEpoch]);
  const presentationIdentity = JSON.stringify([
    generation,
    storeId,
    sessionId,
    workspaceId,
    viewSelection,
  ]);
  const available =
    !suspended && !!selection && !selection.viewLoading && !selection.permissionUnavailable;
  const priorRows = useRef<Map<string, string> | undefined>(undefined);
  const representatives = useMemo(() => {
    const entries = new Map<string, string>();
    for (const message of messages)
      if (!message.originMessage && message.sessionId === sessionId && message.runId)
        entries.set(message.runId, message.id);
    const previous = priorRows.current;
    if (previous && previous.size === entries.size) {
      const order = previous.keys();
      let same = true;
      for (const [run, message] of entries)
        if (order.next().value !== run || previous.get(run) !== message) {
          same = false;
          break;
        }
      if (same) return previous;
    }
    return entries;
  }, [messages, sessionId]);
  useEffect(() => {
    priorRows.current = representatives;
  }, [representatives]);
  const view = useMemo(
    () =>
      JSON.stringify(
        (executionRuns ?? selection?.runs ?? [])
          .filter((run) => storeId && sessionId && presentableRun(run, storeId, sessionId))
          .map(nativeRunFact) ?? [],
      ),
    [executionRuns, selection?.runs, storeId, sessionId],
  );
  const [retryRevision, setRetryRevision] = useState(0);
  const observed = useMemo(
    () =>
      new Map(
        [...(windowRuns ?? []), ...(JSON.parse(view) as NativeRunFact[])]
          .filter((run) => run.sessionId === sessionId && run.originStoreId === storeId)
          .map((run) => [run.id, run]),
      ),
    [view, windowRuns, sessionId, storeId],
  );
  const cache = useRef({
    scope,
    presentationIdentity,
    bridge,
    retryRevision,
    read: new Map<string, { run?: NativeRunFact; revision: number }>(),
  });
  const [state, setState] = useState<{
    scope: string;
    presentationIdentity: string;
    bridge?: NativeBridge;
    terminal: NativeRunFact[];
    runs: NativeRunFact[];
    error?: string;
  }>({
    scope,
    presentationIdentity,
    bridge,
    terminal: [],
    runs: [],
  });
  useEffect(() => {
    if (
      cache.current.scope !== scope ||
      cache.current.presentationIdentity !== presentationIdentity ||
      cache.current.bridge !== bridge ||
      cache.current.retryRevision !== retryRevision
    )
      cache.current = { scope, presentationIdentity, bridge, retryRevision, read: new Map() };
    if (
      !bridge ||
      !storeId ||
      !sessionId ||
      !workspaceId ||
      viewSelection === undefined ||
      !available
    )
      return;
    const current = cache.current;
    // A verified View supersedes this scope's older metadata even after leaving its bounded page.
    for (const [id, run] of observed) current.read.set(id, { run, revision: observationRevision });
    const publish = (error?: string) =>
      setState((previous) => {
        const terminal = new Map(
          (previous.presentationIdentity === presentationIdentity && previous.bridge === bridge
            ? previous.terminal
            : []
          ).map((run) => [run.id, run]),
        );
        // Keep display only, never seed the fresh read cache or its request eligibility.
        for (const [id, run] of [
          ...[...current.read].map(([id, entry]) => [id, entry.run] as const),
          ...observed,
        ]) {
          terminal.delete(id);
          if (run && !run.isActive && ['completed', 'failed', 'cancelled'].includes(run.status))
            terminal.set(id, run);
        }
        const terminalRuns = [...terminal.values()];
        const runs = [...current.read.values()].flatMap((entry) => (entry.run ? [entry.run] : []));
        if (
          previous.scope === scope &&
          previous.presentationIdentity === presentationIdentity &&
          previous.bridge === bridge &&
          previous.error === error &&
          sameRows(previous.runs, runs) &&
          sameRows(previous.terminal, terminalRuns)
        )
          return previous;
        return {
          scope,
          presentationIdentity,
          bridge,
          terminal: terminalRuns,
          runs,
          error,
        };
      });
    publish();
    const pending = [...representatives].filter(([id]) => {
      const previous = current.read.get(id);
      return (
        !observed.has(id) &&
        (!previous ||
          ((previous.run?.isActive || previous.run?.status === 'interrupted' || !previous.run) &&
            previous.revision !== observationRevision))
      );
    });
    let active = true,
      readId: string | undefined;
    const cancel = new AbortController();
    const yieldHistory = historyBudget(cancel.signal);
    void (async () => {
      for (let index = 0; index < pending.length; index += 32) {
        if (index && pending.length > 256) await yieldHistory();
        if (!active) return;
        const batch = pending.slice(index, index + 32);
        readId = crypto.randomUUID();
        const page: NativeResult = await nativeReadDeadline(
          bridge.request({
            method: 'toolMessages.runs',
            generation,
            viewSelection,
            historyEpoch,
            readId,
            messageIds: batch.map(([, id]) => id),
          }),
        );
        if (!active) return;
        if (
          !page ||
          !('runs' in page) ||
          !('kind' in page) ||
          page.kind !== 'toolMessages.runs' ||
          page.readId !== readId ||
          page.scope.generation !== generation ||
          page.scope.storeId !== storeId ||
          page.scope.sessionId !== sessionId ||
          page.scope.workspaceId !== workspaceId ||
          page.scope.viewSelection !== viewSelection ||
          page.scope.historyEpoch !== historyEpoch ||
          page.runs.some(
            (run) =>
              !presentableRun(run, storeId, sessionId) || !batch.some(([id]) => id === run.id),
          ) ||
          new Set(page.runs.map((run) => run.id)).size !== page.runs.length
        )
          throw Error('run_message_identity_mismatch');
        for (const [id] of batch)
          current.read.set(id, {
            run: page.runs.find((run) => run.id === id),
            revision: observationRevision,
          });
      }
      // Each historical page can regroup the transcript. Publish the verified read together.
      if (active && pending.length) publish();
    })().catch(() => {
      if (active) publish(displayText('activity', 'cannotVerifyThisTurnSStatusThe'));
    });
    return () => {
      active = false;
      cancel.abort();
      if (readId)
        void bridge.request({ method: 'toolMessages.close', generation, readId }).catch(() => {});
    };
  }, [
    bridge,
    generation,
    storeId,
    sessionId,
    workspaceId,
    viewSelection,
    historyEpoch,
    scope,
    presentationIdentity,
    available,
    representatives,
    observed,
    observationRevision,
    retryRevision,
  ]);
  const runs = useMemo(() => {
    const values = new Map(
      (state.presentationIdentity === presentationIdentity && state.bridge === bridge
        ? state.terminal.filter((run) => representatives.has(run.id))
        : []
      ).map((run) => [run.id, run]),
    );
    if (
      state.scope === scope &&
      state.presentationIdentity === presentationIdentity &&
      state.bridge === bridge
    )
      for (const run of state.runs) values.set(run.id, run);
    // The newer verified View wins over an older metadata response, including explicit recovery.
    for (const run of observed.values()) values.set(run.id, run);
    return [...values.values()];
  }, [state, scope, presentationIdentity, bridge, representatives, observed]);
  const error =
    state.scope === scope &&
    state.presentationIdentity === presentationIdentity &&
    state.bridge === bridge
      ? state.error
      : undefined;
  const resolved = useMemo(() => new Set(runs.map((run) => run.id)), [runs]);
  return {
    runs,
    loading:
      !error &&
      [...representatives.keys()].some(
        (id) =>
          !resolved.has(id) &&
          (cache.current.scope !== scope ||
            cache.current.retryRevision !== retryRevision ||
            !cache.current.read.has(id)),
      ),
    error,
    retry: () => setRetryRevision((value) => value + 1),
  };
}

export function nativeReplyKey(scope: string, message: Message) {
  return JSON.stringify([
    scope,
    message.id,
    message.sessionId,
    message.runId,
    message.seq,
    message.status,
    message.contentFormat,
    message.originMessage,
    message.outputBody,
    message.content,
  ]);
}

function indexEntry<T>(groups: Map<string, T[]>, key: string, value: T) {
  const group = groups.get(key);
  if (group) group.push(value);
  else groups.set(key, [value]);
}

/** A runtime review can have a real Interaction without a model Tool message. */
export function insertNativePlanReviewHistory(
  models: DesktopMessage[],
  messages: readonly Message[],
  executions: readonly NativeToolExecution[],
  storeId: string,
  sessionId: string,
) {
  const receipts = new Map<string, Message>();
  for (const message of messages) {
    if (
      !message.originMessage &&
      message.sessionId === sessionId &&
      message.runId &&
      (message.role === 'tool' || message.role === 'assistant') &&
      message.sourceIds?.length === 1
    )
      receipts.set(message.sourceIds[0]!, message);
  }
  const visible = new Map(models.map((model) => [model.id, model]));
  const presented = new Set(models.map((model) => model.presentationKey));
  const anchors = new Map<string, DesktopMessage>();
  // The execution snapshot follows the original dispatch order.
  for (const entry of executions) {
    if (entry.originStoreId !== storeId || entry.sessionId !== sessionId || !entry.runId) continue;
    const receipt = receipts.get(entry.id);
    if (receipt?.runId === entry.runId) {
      const model = visible.get(receipt.id) ?? visible.get(`${receipt.id}:reasoning`);
      if (model?.turnId) anchors.set(entry.runId, model);
      continue;
    }
    if (
      entry.kind !== 'tool' ||
      entry.definitionId !== 'planning.review' ||
      entry.definitionVersion !== '1' ||
      entry.status !== 'succeeded' ||
      !entry.authorization?.dispatched
    )
      continue;
    const anchor = anchors.get(entry.runId);
    const presentationKey = nativeToolPresentationKey(storeId, sessionId, entry.runId, entry.id);
    if (!anchor || presented.has(presentationKey)) continue;
    const row: DesktopMessage = {
      id: `native-execution:${entry.id}`,
      role: 'tool',
      toolName: 'planning.review',
      text: '',
      status: 'completed',
      settled: true,
      presentation: 'standalone',
      presentationKey,
      turnId: anchor.turnId,
    };
    models.splice(models.indexOf(anchor) + 1, 0, row);
    anchors.set(entry.runId, row);
    presented.add(presentationKey);
  }
}

/** Original Conversation presentation from exact public Run ownership and confirmed tool receipts. */
function nativeRunFailure(reason: string | null, interrupted: boolean) {
  const delivery = 'final_file_delivery_failed';
  if (reason === delivery || reason?.startsWith(delivery + ':')) {
    const name = reason.slice(delivery.length + 1);
    return {
      summary: displayText('activity', 'fileDeliveryFailed'),
      text:
        name &&
        name.length <= 160 &&
        name === name.trim() &&
        name !== '.' &&
        name !== '..' &&
        !/[\\/:\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name)
          ? displayText('activity', 'fileAttachmentFailedNamed', [name])
          : displayText('activity', 'fileAttachmentFailed'),
    };
  }
  switch (reason) {
    case 'child_deadline_exceeded':
      return {
        summary: displayText('activity', 'subagentTimedOut'),
        text: displayText('activity', 'theSubagentStoppedAtThe30Minute'),
      };
    case 'model_body_storage_full':
      return {
        summary: displayText('activity', 'notEnoughDiskSpaceForKiteData'),
        text: displayText('activity', 'kiteSDataDiskIsFullThis'),
      };
    case 'context_source_unavailable':
      return {
        summary: displayText('activity', 'couldNotReadWorkspaceContext'),
        text: displayText('activity', 'cannotReadProjectInstructionsCheckTheWorkspace'),
      };
    case 'necessary_condition_unsatisfied':
      return {
        summary: displayText('activity', 'turnCompletionRequirementsNotMet'),
        text: displayText('activity', 'requiredConditionsAreUnmetSoThisTurn'),
      };
    case 'plan_revision_not_reviewed':
      return {
        summary: displayText('activity', 'revisedPlanNotSubmittedForReview'),
        text: displayText('activity', 'revisedPlanSavedReviewAndResubmitIt'),
      };
    case 'plan_progress_unconfirmed':
      return {
        summary: displayText('activity', 'somePlanStepsAreNotConfirmedComplete'),
        text: displayText('activity', 'kiteCannotVerifyAllStepCompletionRecords'),
      };
    case 'service_shutdown':
      return {
        summary: displayText('activity', 'kiteServiceExited'),
        text: displayText('activity', 'theTurnStoppedWhenTheKiteService'),
      };
    case 'model_request_format_rejected':
      return {
        summary: displayText('activity', 'modelRequestFormatRejected'),
        text: displayText('activity', 'modelIdentityFormatRejected'),
      };
    case 'model_request_construction_failed':
      return {
        summary: displayText('activity', 'modelRequestPreparationFailed'),
        text: displayText('activity', 'modelRequestConstructionFailed'),
      };
    case 'model_request_serialization_failed':
      return {
        summary: displayText('activity', 'modelRequestPreparationFailed'),
        text: displayText('activity', 'modelRequestSerializationFailed'),
      };
    case 'model_request_decode_failed':
      return {
        summary: displayText('activity', 'modelRequestPreparationFailed'),
        text: displayText('activity', 'modelRequestDecodeFailed'),
      };
    case 'model_authentication_failed':
      return {
        summary: displayText('activity', 'modelServiceAuthenticationFailed'),
        text: displayText('activity', 'theModelServiceRejectedThisConnectionS'),
      };
    case 'model_payment_required':
      return {
        summary: displayText('activity', 'modelServiceBillingNeedsAttention'),
        text: displayText('activity', 'theModelServiceReturnedHttp402Check'),
      };
    case 'model_permission_denied':
      return {
        summary: displayText('activity', 'modelServiceDeniedAccess'),
        text: displayText('activity', 'thisConnectionLacksPermissionForThisRequest'),
      };
    default:
      return interrupted
        ? {
            summary: displayText('activity', 'turnInterrupted'),
            text: displayText('activity', 'thisTurnWasInterruptedWithoutAFinal'),
          }
        : {
            summary: displayText('activity', 'turnEndedUnexpectedly'),
            text: displayText('activity', 'noFinalReplyWasGeneratedAndThe'),
          };
  }
}

type ShellPage = NonNullable<NativeToolMessageFact['shellSession']>;
type ShellStop = NonNullable<NativeToolMessageFact['shellStop']>;

function positionOrder(left: ShellPage['end'], right: ShellPage['end']) {
  if (left.afterSeq === right.afterSeq) return Math.sign(left.offset - right.offset);
  return BigInt(left.afterSeq) < BigInt(right.afterSeq) ? -1 : 1;
}

function foldShellActivity(
  modeled: DesktopMessage[],
  messages: readonly Message[],
  pages: ReadonlyMap<string, ShellPage>,
  stops: ReadonlyMap<string, ShellStop>,
) {
  type Group = {
    index: number;
    last: ShellPage;
    shell: NonNullable<DesktopMessage['shell']>;
    parts: string[];
    foldedRead: boolean;
    foldedStop: boolean;
    retainedSettlement: boolean;
  };
  const groups = new Map<string, Group>();
  const starters = new Map<string, Group>();
  const targetKey = (session: string, fact: ShellPage | ShellStop) =>
    JSON.stringify([session, fact.sessionId, fact.jobExecutionId, fact.starterExecutionId]);
  const hidden = new Set<number>();
  for (const [index, message] of messages.entries()) {
    if (message.originMessage || !message.runId) continue;
    const page = pages.get(message.id);
    const shell = modeled[index]?.shell;
    if (!shell?.jobStatus) continue;
    const stop = stops.get(message.id);
    if (shell.operation === 'stop' && shell.cancelRequested && stop) {
      const group = starters.get(targetKey(message.sessionId, stop));
      if (!group || BigInt(message.seq) <= BigInt(messages[group.index]!.seq)) continue;
      // A stop acknowledgement is not the terminal outcome and carries no output cursor.
      // Never replace terminal evidence from a newer Job observation or a read.
      if (!group.last.terminal && !group.retainedSettlement) {
        group.shell = {
          ...group.shell,
          jobStatus: stop.terminal ? shell.jobStatus : group.shell.jobStatus,
          ...(stop.terminal
            ? { exitCode: shell.exitCode, failureReason: shell.failureReason }
            : {}),
        };
        group.retainedSettlement = stop.terminal;
      }
      group.shell = { ...group.shell, cancelRequested: true };
      group.foldedStop = true;
      hidden.add(index);
      continue;
    }
    if (!page) continue;
    const key = JSON.stringify([
      message.sessionId,
      message.runId,
      page.sessionId,
      page.jobExecutionId,
      page.starterExecutionId,
    ]);
    if (shell.operation === 'execute' || shell.operation === 'launch') {
      if (message.sourceIds?.length === 1 && message.sourceIds[0] === page.starterExecutionId) {
        const group: Group = {
          index,
          last: page,
          shell,
          parts: shell.output ? [shell.output] : [],
          foldedRead: false,
          foldedStop: false,
          retainedSettlement:
            !page.terminal &&
            ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(shell.jobStatus),
        };
        groups.set(key, group);
        starters.set(targetKey(message.sessionId, page), group);
      }
      continue;
    }
    const group = groups.get(key);
    if (
      shell.operation !== 'read' ||
      !group ||
      BigInt(message.seq) <= BigInt(messages[group.index]!.seq) ||
      (group.last.terminal && !page.terminal)
    )
      continue;
    const order = positionOrder(page.end, group.last.end);
    const contiguous = page.start && positionOrder(page.start, group.last.end) === 0;
    if (order < 0 || (order > 0 && !contiguous) || (order === 0 && shell.output)) continue;
    if (shell.output) group.parts.push(shell.output);
    group.foldedRead = true;
    group.last = page;
    if (page.terminal || !group.retainedSettlement)
      group.shell = {
        ...group.shell,
        jobStatus: shell.jobStatus,
        exitCode: shell.exitCode,
        timedOut: shell.timedOut,
        failureReason: shell.failureReason,
        outputComplete: shell.outputComplete,
      };
    hidden.add(index);
  }
  for (const group of groups.values()) {
    if (!group.foldedRead && !group.foldedStop && !group.retainedSettlement) continue;
    const message = modeled[group.index]!;
    const { jobStatus } = group.shell;
    const status = jobStatus === 'outcome_unknown' ? 'unknown' : jobStatus;
    modeled[group.index] = {
      ...message,
      status:
        status === 'failed' || status === 'cancelled' || status === 'unknown'
          ? status
          : message.status,
      shell: {
        ...group.shell,
        output: group.parts.length ? group.parts.join('') : undefined,
      },
    };
  }
  return hidden;
}

function hasSavedBrowserPage(fact: NativeToolMessageFact) {
  if (fact.authorization?.dispatched === false) return false;
  if (fact.browserPageReceipt) return true;
  // A large receipt may initially carry only the verified tool kind and
  // outcome. A script or tab listing can succeed without acquiring a page.
  return (
    fact.deferredReceipt &&
    fact.status === 'succeeded' &&
    fact.definitionId.startsWith('browser.structured.') &&
    fact.definitionId !== 'browser.structured.tabs'
  );
}

export function desktopTranscript({
  messages: history,
  runs,
  tools,
  pendingToolMessages,
  executions = [],
  storeId,
  sessionId,
  failureNoticesSince,
  fullReply,
  compressionProgress,
  compressionMessages = [],
  manualCompressionCommands = [],
  manualCompressionNotice,
  openingCommandId,
  historyLoading = false,
  traceTurns = false,
}: {
  messages: readonly Message[];
  runs: readonly NativeRunFact[];
  tools: readonly NativeToolMessageFact[];
  pendingToolMessages?: ReadonlySet<string>;
  executions?: readonly NativeToolExecution[];
  storeId: string;
  sessionId: string;
  failureNoticesSince?: number;
  fullReply?: (message: Message) => string | undefined;
  compressionProgress?: NativeSelection['compressionProgress'];
  compressionMessages?: NativeSelection['compressionMessages'];
  manualCompressionCommands?: readonly string[];
  /** An optimistic input already on screen can anchor its own completed Run. */
  openingCommandId?: string;
  manualCompressionNotice?: {
    commandId: string;
    afterMessageId?: string;
    outcomeUnknown?: boolean;
  };
  historyLoading?: boolean;
  traceTurns?: boolean;
}): { messages: DesktopMessage[]; turnActivity?: TurnActivity } {
  const observed = new Map(
    runs
      .filter(
        (run) =>
          !run.compressionReset &&
          !run.transcriptExcluded &&
          presentableRun(run, storeId, sessionId),
      )
      .map((run) => [run.id, run]),
  );
  const runsByCommand = new Map<string, string | null>();
  for (const run of observed.values()) {
    if (run.originStoreId !== storeId || !run.originCommandId) continue;
    runsByCommand.set(run.originCommandId, runsByCommand.has(run.originCommandId) ? null : run.id);
  }
  const identity = (runId: string) => JSON.stringify(['native-run', storeId, sessionId, runId]);
  const compressionIdentity = (runId: string, executionId: string) =>
    JSON.stringify(['native-compression', storeId, sessionId, runId, executionId]);
  const resultContinuations = new Map<string, string>();
  const continuationByRun = new Map<string, string>();
  const conversationTurnByRun = new Map<string, string | null>();
  const openingByRun = new Map<string, { messageId: string; conversationTurnId?: string } | null>();
  if (traceTurns) {
    for (const run of observed.values()) {
      if (
        run.originStoreId === storeId &&
        run.continuedFromRunId &&
        run.continuedFromRunId !== run.id
      ) {
        continuationByRun.set(run.id, identity(run.continuedFromRunId));
      }
      if (
        run.originStoreId === storeId &&
        run.agentContinuationOf &&
        run.agentContinuationOf !== run.id
      ) {
        continuationByRun.set(run.id, identity(run.agentContinuationOf));
        if (run.conversationTurnId)
          conversationTurnByRun.set(
            run.id,
            run.conversationTurnId === run.id ? null : run.conversationTurnId,
          );
      }
    }
    for (const message of history) {
      const result = message.agentResult;
      const run = message.runId ? observed.get(message.runId) : undefined;
      if (
        !result?.parentRunId ||
        !message.runId ||
        message.runId === result.parentRunId ||
        message.sessionId !== sessionId ||
        message.originMessage ||
        message.role !== 'system' ||
        message.status !== 'complete' ||
        message.sourceIds?.length !== 1 ||
        message.sourceIds[0] !== result.sourceId ||
        (run && run.originStoreId !== storeId)
      )
        continue;
      const parentTurn = identity(result.parentRunId);
      const knownParent = continuationByRun.get(message.runId);
      if (knownParent && knownParent !== parentTurn) continue;
      continuationByRun.set(message.runId, parentTurn);
      resultContinuations.set(message.id, parentTurn);
      if (message.id !== result.sourceId || result.outcome === 'outcome_unknown') continue;

      const knownConversationTurn = conversationTurnByRun.get(message.runId);
      if (
        knownConversationTurn === null ||
        (result.conversationTurnId &&
          (result.conversationTurnId === message.runId ||
            (knownConversationTurn && knownConversationTurn !== result.conversationTurnId)))
      ) {
        conversationTurnByRun.set(message.runId, null);
        openingByRun.set(message.runId, null);
        continue;
      }
      const existing = openingByRun.get(message.runId);
      const opening =
        existing === undefined || existing?.messageId === message.id
          ? { messageId: message.id, conversationTurnId: result.conversationTurnId }
          : null;
      if (!opening && (existing?.conversationTurnId || result.conversationTurnId))
        conversationTurnByRun.set(message.runId, null);
      openingByRun.set(message.runId, opening);
    }
    for (const [runId, opening] of openingByRun)
      if (opening?.conversationTurnId) conversationTurnByRun.set(runId, opening.conversationTurnId);
  }
  const receivingUserRuns = new Set(conversationTurnByRun.values());
  const turnsWaitingForOpening = new Set<string>();
  for (const run of observed.values()) {
    if (
      traceTurns &&
      (run.isActive ||
        historyLoading ||
        (run.status === 'completed' && conversationTurnByRun.get(run.id))) &&
      run.originStoreId === storeId &&
      run.agentContinuationOf &&
      run.agentContinuationOf !== run.id &&
      !openingByRun.get(run.id)
    )
      turnsWaitingForOpening.add(identity(run.id));
  }
  // The View and complete history have independent readers. Only same-scope
  // compression metadata may fill that handoff; the bounded View never replaces
  // history or supplies summary bytes. A confirmed history terminal wins.
  const merged = new Map(history.map((message) => [message.id, message]));
  const additions = new Set<string>();
  for (const fact of compressionMessages) {
    if (
      !fact.compression ||
      fact.originMessage ||
      fact.sessionId !== sessionId ||
      !fact.runId ||
      !observed.has(fact.runId)
    )
      continue;
    const previous = merged.get(fact.id);
    if (!previous) {
      merged.set(fact.id, { ...fact, content: '' });
      additions.add(fact.id);
    } else if (
      previous.compression?.id === fact.compression.id &&
      previous.sessionId === fact.sessionId &&
      previous.runId === fact.runId &&
      previous.sourceIds?.length === 1 &&
      fact.sourceIds?.length === 1 &&
      previous.sourceIds[0] === fact.sourceIds[0] &&
      !['completed', 'failed', 'cancelled'].includes(previous.compression.status)
    )
      merged.set(fact.id, { ...previous, compression: fact.compression });
  }
  // History already places verified input replacements at their original display
  // position. Its immutable physical sequences may therefore be out of order.
  const messages = [...merged.values()].filter((message) => !additions.has(message.id));
  const added = [...additions]
    .map((id) => merged.get(id)!)
    .sort((left, right) => {
      const a = BigInt(left.seq),
        b = BigInt(right.seq);
      return a < b ? -1 : a > b ? 1 : 0;
    });
  for (const fact of added) {
    // The optimization belongs immediately before its response, never in place of it.
    const optimized = isContextOptimization(fact);
    const index = messages.findIndex(
      (message) =>
        BigInt(message.seq) > BigInt(fact.seq) ||
        (optimized && message.seq === fact.seq && message.runId === fact.runId),
    );
    messages.splice(index === -1 ? messages.length : index, 0, fact);
  }
  const replies = completeRunReplies({
    messages,
    runs: [...observed.values()],
    sessionId,
    fullContent: fullReply,
    copyScope: 'final',
  });
  const toolsByMessage = new Map<string, NativeToolMessageFact[]>();
  const progressMessages = new Set<string>();
  const planReviewStops = new Set<string>();
  for (const fact of tools) indexEntry(toolsByMessage, fact.messageId, fact);
  const executionsById = new Map<string, NativeToolExecution[]>();
  const uncertainToolsByRun = new Map<string, string[]>();
  for (const execution of executions) {
    if (execution.kind === 'model' && !isRunModel(execution, observed.get(execution.runId ?? '')))
      continue;
    indexEntry(executionsById, execution.id, execution);
    if (
      execution.planReviewSkipped &&
      execution.kind === 'tool' &&
      execution.definitionId === 'planning.review' &&
      execution.definitionVersion === '1' &&
      execution.status === 'succeeded' &&
      execution.originStoreId === storeId &&
      execution.sessionId === sessionId &&
      execution.runId &&
      observed.get(execution.runId)?.status === 'cancelled'
    )
      planReviewStops.add(execution.runId);
    if (
      execution.kind === 'tool' &&
      execution.status === 'outcome_unknown' &&
      execution.originStoreId === storeId &&
      execution.sessionId === sessionId &&
      execution.runId &&
      observed.get(execution.runId)?.status === 'interrupted'
    )
      indexEntry(
        uncertainToolsByRun,
        execution.runId,
        desktopToolPresentation(execution).title ?? execution.definitionId,
      );
  }
  const supersededReplies = traceTurns
    ? supersededInterruptedReplies({
        messages,
        activityFinals: replies,
        runs: observed,
        executions: executionsById,
        storeId,
        sessionId,
      })
    : undefined;
  const callsById = new Map<
    string,
    {
      call: NonNullable<Message['toolCalls']>[number];
      message: Message;
    }[]
  >();
  let latestActiveReply: Message | undefined;
  for (const message of messages) {
    if (message.role !== 'assistant' || message.sessionId !== sessionId) continue;
    if (!message.originMessage && message.runId && observed.get(message.runId)?.isActive)
      latestActiveReply = message;
    for (const call of message.toolCalls ?? []) {
      const key = JSON.stringify([message.runId, call.id]);
      indexEntry(callsById, key, { call, message });
    }
  }
  const compressionRun = compressionProgress && observed.get(compressionProgress.runId);
  const compressing =
    compressionRun?.isActive && compressionRun.originStoreId === compressionProgress?.originStoreId;
  // The history reader can see a successful summary before publication, while
  // the independent progress snapshot is already clear. A pending last model
  // in an active turn is not yet evidence that publication was abandoned.
  const displayMessages = messages.filter(
    (message) =>
      (!message.childBatchSummary || message.sessionId === sessionId) &&
      message.compression?.status !== 'running' &&
      !(
        message === latestActiveReply &&
        message.compression?.status === 'unpublished' &&
        !compressing
      ) &&
      !(
        compressing &&
        message.compression?.status === 'unpublished' &&
        !message.originMessage &&
        message.runId === compressionRun.id &&
        message.sourceIds?.length === 1 &&
        message.sourceIds[0] === compressionProgress?.executionId
      ),
  );
  const manualCompressionResults = new Set(
    displayMessages.flatMap((message) =>
      message.compression?.trigger === 'manual' &&
      !message.originMessage &&
      message.sessionId === sessionId &&
      message.runId
        ? [message.runId]
        : [],
    ),
  );
  const conversationRuns = new Map(observed);
  for (const run of observed.values()) {
    if (
      manualCompressionResults.has(run.id) ||
      (run.originStoreId === storeId &&
        run.originCommandId &&
        manualCompressionCommands.includes(run.originCommandId))
    )
      conversationRuns.delete(run.id);
  }
  const blankCompletedReplies = new Map<string, boolean>();
  if (!historyLoading)
    for (const message of displayMessages) {
      const run = message.runId && conversationRuns.get(message.runId);
      if (
        !run ||
        run.status !== 'completed' ||
        run.originStoreId !== storeId ||
        message.sessionId !== sessionId ||
        message.originMessage ||
        isContextOptimization(message) ||
        message.role === 'user'
      )
        continue;
      // Report an invalid empty terminal response without retrying or altering the saved turn.
      // A separate visible response or tool result belongs to the original turn.
      const output = message.outputBody;
      blankCompletedReplies.set(
        run.id,
        blankCompletedReplies.get(run.id) !== false &&
          message.role === 'assistant' &&
          message.status === 'complete' &&
          message.contentFormat !== 'unsupported' &&
          !message.content &&
          !message.toolCalls?.length &&
          output?.complete === true &&
          output.contentBytes === '0' &&
          output.toolCallCount === 0,
      );
    }
  const shellPages = new Map<string, ShellPage>();
  const shellStops = new Map<string, ShellStop>();
  const sealedTimings = new Map<
    string,
    NonNullable<NonNullable<Message['originMessage']>['turnTiming']>
  >();
  const displayMessagesById = new Map(displayMessages.map((message) => [message.id, message]));
  const modeled = desktopMessages(displayMessages).map((model) => {
    if (model.childBatchSummary)
      return {
        ...model,
        childBatchSummary: {
          ...model.childBatchSummary,
          members: model.childBatchSummary.members.map((member) => ({
            ...member,
            identity: JSON.stringify([storeId, member.childSessionId]),
          })),
        },
      };
    const message = displayMessagesById.get(model.id)!;
    const origin = message.originMessage;
    const sealedTurnId =
      traceTurns &&
      message.sessionId === sessionId &&
      message.runId === null &&
      origin?.runId &&
      origin.sessionId !== sessionId &&
      message.compression?.trigger !== 'manual' &&
      !model.agentResult &&
      !model.agentMessage
        ? JSON.stringify([
            'sealed-run',
            storeId,
            sessionId,
            origin.storeId,
            origin.sessionId,
            origin.runId,
          ])
        : undefined;
    const runId = !message.originMessage && message.sessionId === sessionId ? message.runId : null;
    if (sealedTurnId && origin?.completedReply && origin.turnTiming)
      sealedTimings.set(sealedTurnId, origin.turnTiming);
    const run = runId ? observed.get(runId) : undefined;
    const localRunId = run && run.originStoreId !== storeId ? null : runId;
    const manualCompression = message.compression?.trigger === 'manual';
    const compressionReason = message.compression?.reason ?? run?.reason;
    const compressionFailure =
      manualCompression &&
      (message.compression?.status === 'failed' ||
        message.compression?.status === 'unpublished' ||
        (message.compression?.status === 'cancelled' && compressionReason === 'service_shutdown'))
        ? compressionFailureReason(compressionReason)
        : undefined;
    const manualCompressionCommand = manualCompression
      ? (message.originCommandId ?? run?.originCommandId)
      : undefined;
    const compressionRowRunId = run?.id ?? (manualCompression ? runId : undefined);
    const opening = localRunId ? openingByRun.get(localRunId) : undefined;
    const conversationTurnId = localRunId ? conversationTurnByRun.get(localRunId) : undefined;
    const agentResultOpening = !!model.agentResult && opening?.messageId === message.id;
    // The saved opening can establish presentation scope before Run metadata loads.
    // Final reply status and actions still require the actual observed Run.
    const presentationRunId =
      run?.id ??
      (localRunId && (opening?.conversationTurnId || receivingUserRuns.has(localRunId))
        ? localRunId
        : undefined);
    // Keep the original answer and its question for display. Only its verified
    // delivery decides whether it belongs inside the receiving Turn's process.
    const inputKind =
      message.inputKind === 'interaction.answer' && !origin && model.askReply
        ? (message.answerDeliveryKind ?? message.inputKind)
        : message.inputKind;
    const scopedInputKind =
      inputKind === 'input.steer' || inputKind === 'interaction.answer' ? inputKind : undefined;
    const originalUserTurn =
      traceTurns &&
      localRunId &&
      model.role === 'user' &&
      message.status === 'complete' &&
      (inputKind === undefined || inputKind === 'input.follow_up')
        ? localRunId
        : undefined;
    // A local submission and its saved user record keep one DOM identity.
    // Never correlate equal text or borrow an ancestor's input identity.
    const inputCommandId =
      message.role === 'user' && !message.originMessage && message.sessionId === sessionId
        ? message.originCommandId
        : undefined;
    const fact = toolsByMessage
      .get(message.id)
      ?.find(
        (entry) => message.sourceIds?.length === 1 && entry.executionId === message.sourceIds[0],
      );
    // The current View can establish a tool's display classification before
    // the receipt metadata GET returns. It does not establish its result.
    const execution =
      !fact && run && message.role === 'tool' && message.sourceIds?.length === 1
        ? executionsById
            .get(message.sourceIds[0]!)
            ?.find(
              (entry) =>
                entry.kind === 'tool' &&
                entry.originStoreId === storeId &&
                entry.sessionId === sessionId &&
                entry.runId === run.id,
            )
        : undefined;
    if (message.role === 'tool' && (fact ?? execution)?.definitionId === PLAN_PROGRESS_TOOL)
      progressMessages.add(message.id);
    const liveInput =
      run && message.role === 'tool' && message.sourceIds?.length === 1
        ? toolsByMessage
            .get(`native-execution:${message.sourceIds[0]}`)
            ?.find(
              (entry) =>
                entry.executionId === message.sourceIds![0] &&
                entry.inputSource?.storeId === storeId &&
                entry.inputSource.sessionId === sessionId &&
                entry.inputSource.runId === run.id &&
                entry.inputSource.toolCallId === message.toolCallId &&
                (!execution ||
                  (execution.definitionId === entry.definitionId &&
                    execution.definitionVersion === entry.definitionVersion)) &&
                (!fact ||
                  (fact.definitionId === entry.definitionId &&
                    fact.definitionVersion === entry.definitionVersion)),
            )
        : undefined;
    const originalCalls =
      liveInput ||
      (!fact &&
        !execution &&
        message.role === 'tool' &&
        message.sessionId === sessionId &&
        message.sourceIds?.length === 1)
        ? (callsById
            .get(JSON.stringify([message.runId, message.toolCallId]))
            ?.filter(
              ({ message: source }) =>
                source.originMessage?.storeId === message.originMessage?.storeId &&
                source.originMessage?.sessionId === message.originMessage?.sessionId &&
                source.originMessage?.runId === message.originMessage?.runId &&
                BigInt(source.seq) < BigInt(message.seq),
            ) ?? [])
        : [];
    const originalCall = originalCalls.length === 1 ? originalCalls[0] : undefined;
    if (
      localRunId &&
      run?.status === 'cancelled' &&
      message.role === 'tool' &&
      message.status === 'complete' &&
      (fact?.planReviewSkipped ||
        (!fact &&
          pendingToolMessages?.has(message.id) &&
          (execution?.definitionId ?? originalCall?.call.name) === 'planning.review'))
    )
      planReviewStops.add(localRunId);
    const planCall =
      !fact &&
      !execution &&
      (originalCall?.call.name === 'planning.read' ||
        originalCall?.call.name === 'planning.write') &&
      originalCall.message.status === 'complete' &&
      originalCall.message.contentFormat !== 'unsupported'
        ? originalCall.call.name
        : undefined;
    const displayTool =
      execution ?? (planCall ? { definitionId: planCall, definitionVersion: '1' } : undefined);
    let inputCompatible = originalCalls.length === 0;
    const inputPresentation = liveInput ? nativeShellInputPresentation(liveInput) : undefined;
    if (
      originalCalls.length === 1 &&
      originalCalls[0]!.message.status === 'complete' &&
      originalCalls[0]!.message.contentFormat !== 'unsupported' &&
      originalCalls[0]!.call.name === liveInput?.definitionId
    ) {
      try {
        const args = JSON.parse(originalCalls[0]!.call.arguments);
        const input = liveInput!.shellInput;
        inputCompatible =
          input?.command !== undefined
            ? args.command === input.command && args.key === input.shellId
            : args.shellId === (input?.shellId ?? input?.sessionId);
      } catch {
        /* Preserve the original unverified record on a conflicting call. */
      }
    }
    const factMessage = fact
      ? desktopToolMessage(
          fact,
          message.id,
          fact.shellInput && message.deferredText ? '' : message.content,
        )
      : undefined;
    const shell = factMessage?.shell;
    if (fact?.shellSession && shell?.jobStatus) shellPages.set(message.id, fact.shellSession);
    if (fact?.shellStop && shell?.jobStatus) shellStops.set(message.id, fact.shellStop);
    let jobUpdate:
      | NativeToolMessageFact['shellJobSettlement']
      | { jobStatus: 'running' | 'dispatching' };
    let jobReview: DesktopMessage['approval'];
    let jobCancelRequested = false;
    if (fact?.shellJobExecutionId && shell?.jobExecutionId && run && !message.originMessage) {
      const launch = {
        executionId: fact.executionId,
        originStoreId: run.originStoreId,
        sessionId,
        runId: run.id,
        jobExecutionId: shell.jobExecutionId,
      };
      const jobs = executionsById.get(launch.jobExecutionId);
      jobCancelRequested =
        jobs?.some(
          (job) => nativeShellJobMatches(job, launch) && typeof job.cancelRequestedAt === 'number',
        ) ?? false;
      jobUpdate = jobs
        ?.map((job) => nativeShellJobSettlement(job, launch, !!fact.shellSession))
        .find(Boolean);
      // A zero-wait receipt can predate dispatch. The read-only observation
      // carries the Job's state even when it omits authorization details.
      if (!jobUpdate && fact.shellSession && shell.jobStatus === 'planned' && jobs)
        jobUpdate = nativeShellJobProgress(jobs, launch);
      // A zero-wait Tool receipt can also arrive before the Job's Auto check.
      if (
        !jobUpdate &&
        !jobCancelRequested &&
        run.isActive &&
        fact.shellSession &&
        shell.jobStatus === 'planned' &&
        !fact.authorization?.human
      ) {
        const current = jobs?.find(
          (job) =>
            nativeShellJobMatches(job, launch) &&
            job.status === 'planned' &&
            !job.authorization?.dispatched,
        );
        const review = authorizationApproval(current?.authorization);
        if (review) jobReview = review;
      }
    }
    const result: DesktopMessage = {
      ...(factMessage ?? model),
      ...(jobReview ? { approval: jobReview, dispatchCommitted: false, settled: false } : {}),
      ...(factMessage?.toolName === 'browser_execute' &&
      fact?.browserWaitExpired &&
      fact.authorization?.dispatched !== false &&
      localRunId &&
      run
        ? { browserWaitExpired: true as const }
        : {}),
      ...(factMessage?.toolName === 'browser_execute' &&
      (fact?.browserTask || fact?.browserNoPage) &&
      fact.authorization?.dispatched !== false &&
      localRunId &&
      run
        ? fact.browserTask
          ? {
              browserTask: fact.browserTask,
              ...(fact.browserActionReceipt ? { browserActionReceipt: true as const } : {}),
            }
          : { browserNoPage: true as const }
        : {}),
      ...(factMessage?.toolName === 'browser_execute' &&
      fact &&
      hasSavedBrowserPage(fact) &&
      localRunId &&
      run &&
      !run.isActive &&
      ['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status)
        ? { browserPageReceipt: true as const }
        : {}),
      ...(compressionFailure && model.title
        ? { title: `${model.title} · ${compressionFailure}` }
        : {}),
      ...(displayTool && !(factMessage && fact?.definitionId === 'task.message')
        ? desktopToolPresentation({
            ...displayTool,
            ...(execution && mcpSnapshotLabel(execution)),
            ...(liveInput?.label ? { label: liveInput.label, mcpAppId: liveInput.mcpAppId } : {}),
          })
        : {}),
      ...(displayTool?.definitionVersion === '1' &&
      (displayTool.definitionId === 'planning.read' ||
        (!fact && displayTool.definitionId === 'planning.write'))
        ? { text: '' }
        : {}),
      ...(inputPresentation && inputCompatible && (!fact || fact.shellInput?.command === undefined)
        ? {
            shell: {
              ...factMessage?.shell,
              ...inputPresentation,
            },
          }
        : {}),
      ...((jobUpdate || jobCancelRequested) && shell
        ? {
            shell: {
              ...shell,
              ...(inputCompatible ? inputPresentation : undefined),
              ...jobUpdate,
              ...(jobCancelRequested ? { cancelRequested: true } : {}),
            },
          }
        : {}),
      ...(presentationRunId && !model.agentResult && !manualCompression
        ? { turnId: identity(presentationRunId) }
        : {}),
      ...(sealedTurnId ? { turnId: sealedTurnId, sealedTurn: true as const } : {}),
      ...(originalUserTurn ? { conversationTurnId: originalUserTurn } : {}),
      ...(model.agentResult && message.runId && resultContinuations.has(message.id)
        ? {
            turnId: identity(message.runId),
            turnContinuationOf: resultContinuations.get(message.id),
            agentReportContinuation: true as const,
          }
        : {}),
      ...(agentResultOpening
        ? {
            agentResultOpening: true as const,
            ...(conversationTurnId ? { conversationTurnId } : {}),
            agentResult: {
              ...model.agentResult!,
              identity: JSON.stringify([storeId, model.agentResult!.childSessionId]),
              members: message.agentResult?.completionBatch?.map((member) => ({
                ...member,
                identity: JSON.stringify([storeId, member.childSessionId]),
              })),
            },
          }
        : traceTurns && model.agentResult
          ? { presentation: 'hidden' as const }
          : {}),
      ...(inputCommandId ? { presentationKey: inputCommandId } : {}),
      ...(run && message.role === 'tool' && message.sourceIds?.length === 1
        ? {
            presentationKey: nativeToolPresentationKey(
              storeId,
              sessionId,
              run.id,
              message.sourceIds[0]!,
            ),
          }
        : {}),
      ...(manualCompressionCommand
        ? { presentationKey: manualCompressionCommand }
        : compressionRowRunId && message.compression && message.sourceIds?.length === 1
          ? { presentationKey: compressionIdentity(compressionRowRunId, message.sourceIds[0]!) }
          : {}),
      ...((sealedTurnId || (localRunId && presentationRunId)) &&
      message.role === 'user' &&
      scopedInputKind
        ? { inputKind: scopedInputKind }
        : {}),
      ...(!model.agentResult && !model.agentMessage && replies.has(message.id)
        ? {
            finalReply: true,
            copyText: replies.get(message.id)?.text ?? null,
          }
        : {}),
      ...(supersededReplies?.has(message.id) && model.role === 'assistant' && !model.hasAttachments
        ? { interruptedReplyInActivity: true as const }
        : {}),
      ...(message.deferredText ? { copyText: null } : {}),
    };
    if (run && result.role === 'tool')
      return {
        ...result,
        presentationGroupId: identity(run.id),
      };
    return result;
  });
  const foldedShellActivity = foldShellActivity(modeled, displayMessages, shellPages, shellStops);
  const active = [...conversationRuns.values()].find((run) => run.isActive);
  const lastModel =
    active &&
    executions
      .filter(
        (execution) =>
          isRunModel(execution, active) &&
          execution.runId === active.id &&
          execution.sessionId === sessionId &&
          execution.originStoreId === storeId &&
          execution.id !== compressionProgress?.executionId,
      )
      .at(-1);
  if (traceTurns) {
    const byId = new Map(executions.map((execution) => [execution.id, execution]));
    const activeTurn = active && identity(active.id);
    const reasoningKey = (turnId: string, executionId: string) =>
      JSON.stringify(['native-reasoning', turnId, executionId]);
    const currentModel =
      lastModel && ['dispatching', 'running'].includes(lastModel.status) ? lastModel : undefined;
    let lastModelSeen = false;
    const lastAction =
      active &&
      messages
        .filter(
          (message) =>
            !message.originMessage &&
            !message.compression &&
            !message.agentMessage &&
            !message.agentResult &&
            message.sessionId === sessionId &&
            message.runId === active.id,
        )
        .at(-1);
    const projected = modeled.flatMap((model, index): DesktopMessage[] => {
      if (foldedShellActivity.has(index)) return [];
      // Hidden compression and summary records can shift the original history indices.
      const message = displayMessagesById.get(model.id);
      if (!message || model.systemKind || message.role !== 'assistant' || !model.turnId)
        return [model];
      const source = message.sourceIds?.length === 1 ? message.sourceIds[0] : undefined;
      const running = !!currentModel && currentModel.id === source && model.turnId === activeTurn;
      const execution = source && byId.get(source);
      const visibleText =
        !!message.content || !!(message.outputBody && message.outputBody.contentBytes !== '0');
      const toolRequested =
        message.firstOutput === 'tool_calls' ||
        !!message.toolCalls?.length ||
        !!message.outputBody?.toolCallCount;
      if (lastModel?.id === source && model.turnId === activeTurn) lastModelSeen = true;
      const reasoning = nativeReasoningSource(message);
      const thought: DesktopMessage | undefined = reasoning
        ? {
            id: `${message.id}:reasoning`,
            presentationKey: reasoningKey(model.turnId, reasoning),
            turnId: model.turnId,
            sealedTurn: model.sealedTurn,
            role: 'thinking',
            text: '',
            reasoningSource: message.id,
            reasoningActive: running && !visibleText && !toolRequested && !model.settled,
            settled:
              visibleText ||
              toolRequested ||
              model.settled ||
              (!running && (model.turnId !== activeTurn || !!execution || !!currentModel)),
          }
        : undefined;
      if (!visibleText && model.role === 'thinking') return thought ? [thought] : [];
      if (model.presentation === 'hidden' || (!visibleText && model.settled && !model.finalReply))
        return thought ? [thought] : [model];
      if (
        !visibleText &&
        !model.hasAttachments &&
        !model.finalReply &&
        message.contentFormat !== 'unsupported' &&
        message.outputBody?.readAvailability !== 'unsupported'
      )
        return thought ? [thought] : [];
      const streaming = !!visibleText && !model.settled && running;
      return [...(thought ? [thought] : []), { ...model, streaming }];
    });
    const lastCalls = lastAction?.toolCalls;
    const progressOnly =
      lastAction?.status === 'complete' &&
      !!lastCalls?.length &&
      (!lastAction.outputBody || lastCalls.length === lastAction.outputBody.toolCallCount) &&
      lastCalls.every((call) => call.name === PLAN_PROGRESS_TOOL);
    const waitingForTool =
      lastAction?.role === 'assistant' &&
      !progressOnly &&
      (lastAction.firstOutput === 'tool_calls' ||
        !!lastAction.toolCalls?.length ||
        !!lastAction.outputBody?.toolCallCount);
    const waitingForModelMessage =
      lastModel && !lastModelSeen && (currentModel || lastModel.status === 'succeeded');
    if (activeTurn && (waitingForModelMessage || waitingForTool)) {
      const source =
        (waitingForModelMessage ? lastModel?.id : lastAction?.sourceIds?.[0]) ?? activeTurn;
      projected.push({
        id: `${source}:trace-pending`,
        presentationKey: reasoningKey(activeTurn, source),
        turnId: activeTurn,
        role: 'thinking',
        text: '',
        settled: false,
        tracePending: waitingForModelMessage ? 'reasoning' : 'tool',
      });
    }
    modeled.splice(0, modeled.length, ...projected);
  } else {
    for (const index of [...foldedShellActivity].sort((left, right) => right - left))
      modeled.splice(index, 1);
  }
  const turnsWithMessages = new Set(modeled.map((message) => message.turnId));
  for (const [turnId, timing] of sealedTimings)
    modeled.push({
      id: `native-run-timing:${turnId}`,
      turnId,
      role: 'system',
      systemKind: 'turn_timing',
      text: '',
      settled: true,
      turnStartedAtMs: timing.startedAtMs,
      turnFinishedAtMs: timing.finishedAtMs,
    });
  for (const run of observed.values()) {
    const turnId = identity(run.id);
    if (!conversationRuns.has(run.id)) {
      // A command can stop or fail before the summary has a saved message.
      if (
        !run.isActive &&
        !manualCompressionResults.has(run.id) &&
        ['failed', 'cancelled', 'interrupted'].includes(run.status)
      ) {
        const title = displayText('activity', 'contextCompactionFailed');
        const reason =
          run.status === 'cancelled' && run.reason !== 'service_shutdown'
            ? undefined
            : compressionFailureReason(run.reason);
        modeled.push({
          id: `manual-compression:${turnId}`,
          presentationKey: run.originCommandId,
          role: 'system',
          systemKind: 'compaction',
          text: '',
          title: reason ? `${title} · ${reason}` : title,
          status: 'failed',
          settled: true,
        });
      }
      continue;
    }
    const stoppedByService = run.status === 'cancelled' && run.reason === 'service_shutdown';
    const timedOut = run.status === 'cancelled' && run.reason === 'child_deadline_exceeded';
    const failedOrInterrupted =
      run.status === 'failed' || run.status === 'interrupted' || stoppedByService;
    // The selected View contains older Runs even when only the recent message page
    // is readable. Their timestamps have no row to attach to until that history arrives.
    if (
      !run.isActive &&
      !turnsWithMessages.has(turnId) &&
      !turnsWaitingForOpening.has(turnId) &&
      !(openingCommandId && runsByCommand.get(openingCommandId) === run.id) &&
      (run.status === 'completed' ||
        (historyLoading &&
          !timedOut &&
          (failureNoticesSince === undefined ||
            run.finishedAt === null ||
            run.finishedAt < failureNoticesSince)))
    )
      continue;
    const continuation = continuationByRun.get(run.id);
    const conversationTurnId = conversationTurnByRun.get(run.id);
    modeled.push({
      id: `native-run-timing:${turnId}`,
      presentationKey:
        run.originStoreId === storeId &&
        run.originCommandId &&
        runsByCommand.get(run.originCommandId) === run.id
          ? run.originCommandId
          : undefined,
      turnId,
      ...(continuation
        ? {
            turnContinuationOf: continuation,
            ...(run.continuedFromRunId ? { userRunContinuation: true as const } : {}),
            ...(run.agentContinuationOf ? { agentReportContinuation: true as const } : {}),
          }
        : {}),
      ...(conversationTurnId !== undefined ? { conversationTurnId } : {}),
      role: 'system',
      systemKind: 'turn_timing',
      text: '',
      settled: !run.isActive,
      turnStartedAtMs: run.createdAt,
      ...(run.finishedAt !== null ? { turnFinishedAtMs: run.finishedAt } : {}),
    });
    if (!run.isActive && ['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status))
      modeled.push({
        id: `native-run-terminal:${turnId}`,
        turnId,
        role: 'system',
        systemKind: 'turn_terminal',
        text: '',
        settled: true,
        ...(timedOut || planReviewStops.has(run.id) ? { suppressStopNotice: true } : {}),
        ...(failedOrInterrupted ? { suppressFailureNotice: true } : {}),
        turnTerminalStatus:
          run.status === 'interrupted' || stoppedByService
            ? 'aborted'
            : (run.status as 'completed' | 'failed' | 'cancelled'),
      });
    const blankReply = blankCompletedReplies.get(run.id) === true;
    if (
      !run.isActive &&
      (blankReply ||
        timedOut ||
        (failedOrInterrupted &&
          run.reason !== 'model_reconnect_exhausted' &&
          (failureNoticesSince === undefined ||
            (run.finishedAt !== null && run.finishedAt >= failureNoticesSince))))
    ) {
      const failure = blankReply
        ? {
            summary: displayText('activity', 'modelReturnedNoReply'),
            text: displayText('activity', 'theRequestEndedWithoutADisplayableReply'),
          }
        : (nativeImageFailure(run.reason) ??
          nativeRunFailure(run.reason, run.status === 'interrupted'));
      const uncertainTools = new Set(uncertainToolsByRun.get(run.id));
      const toolNotice =
        !timedOut && uncertainTools.size
          ? displayText('activity', 'thisTurnWasInterruptedTheResultOf', [
              [...uncertainTools]
                .map((title) => displayText('activity', 'interruptedToolName', [title]))
                .join(displayText('activity', 'agentListSeparator')),
            ])
          : undefined;
      let last = -1;
      for (let index = 0; index < modeled.length; index++) {
        const message = modeled[index]!;
        if (
          message.turnId === turnId &&
          message.systemKind !== 'turn_timing' &&
          message.systemKind !== 'turn_terminal'
        )
          last = index;
      }
      modeled.splice(last < 0 ? modeled.length : last + 1, 0, {
        id: `failure:${turnId}`,
        turnId,
        role: 'system',
        ...(blankReply
          ? {
              systemKind: 'model_connection',
              title: failure.summary,
              text: '',
              modelConnectionFailure: { description: failure.text },
            }
          : {
              systemKind: 'turn_failure',
              text: toolNotice ?? failure.text,
              failure: {
                summary: failure.summary,
                ...(!timedOut && { readingOnly: true as const }),
                ...(run.reason ? { reasonCode: run.reason } : {}),
              },
            }),
        settled: true,
        status: 'failed',
      });
    }
  }
  const manualRun = [...observed.values()].find(
    (run) =>
      run.originStoreId === storeId &&
      (manualCompressionNotice
        ? run.originCommandId === manualCompressionNotice.commandId
        : run.isActive && !conversationRuns.has(run.id)),
  );
  const pendingManualCommand = manualCompressionNotice?.commandId ?? manualRun?.originCommandId;
  if (
    pendingManualCommand &&
    !(manualCompressionNotice?.outcomeUnknown && !manualRun) &&
    (!manualRun ||
      (!manualCompressionResults.has(manualRun.id) &&
        (manualRun.isActive || manualRun.status === 'completed')))
  ) {
    const after = manualCompressionNotice?.afterMessageId;
    const anchor = after ? modeled.findIndex((entry) => entry.id === after) : -1;
    modeled.splice(anchor < 0 ? modeled.length : anchor + 1, 0, {
      id: pendingManualCommand,
      presentationKey: pendingManualCommand,
      role: 'system',
      systemKind: 'compaction',
      text: '',
      title: displayText('activity', 'compactingContext'),
      status: 'waiting',
      settled: false,
    });
  }
  const reconnecting =
    active?.status === 'running' && lastModel && modelReconnectInProgress(lastModel, messages)
      ? lastModel
      : undefined;
  nativeModelConnections(
    modeled,
    messages,
    executions,
    conversationRuns,
    storeId,
    sessionId,
    identity,
    {
      current: reconnecting,
      // A summary may belong to a newer user Turn than the Run that spawned the child.
      owner: (runId) =>
        turnsWaitingForOpening.has(identity(runId))
          ? undefined
          : (conversationTurnByRun.get(runId) ?? runId),
    },
  );
  const resuming =
    !!active?.continuedFromRunId &&
    active.status === 'running' &&
    !modeled.some(
      (row) =>
        row.turnId === identity(active.id) &&
        !row.tracePending &&
        (row.role === 'thinking' ||
          row.role === 'tool' ||
          (row.role === 'assistant' &&
            (!!row.text.trim() || row.hasOutputBody || row.hasAttachments))),
    );
  return {
    messages: modeled.filter(
      (model) =>
        !progressMessages.has(model.id) &&
        (!model.turnId ||
          !turnsWaitingForOpening.has(model.turnId) ||
          model.role === 'user' ||
          (model.systemKind === 'turn_timing' &&
            model.agentReportContinuation &&
            model.conversationTurnId)),
    ),
    ...(active
      ? {
          turnActivity: {
            turnId: identity(active.id),
            ...(reconnecting
              ? { responsePhase: 'reconnecting' as const }
              : resuming
                ? { responsePhase: 'resuming' as const }
                : {}),
            ...(compressing && active.id === compressionRun.id ? { hideRunningStatus: true } : {}),
            ...(traceTurns && !active.continuedFromRunId && continuationByRun.has(active.id)
              ? { automaticAgentSummary: true as const }
              : {}),
            ...(turnsWaitingForOpening.has(identity(active.id))
              ? { awaitingAgentResultOpening: true as const }
              : {}),
            status:
              active.status === 'cancelling'
                ? ('cancelling' as const)
                : active.status.startsWith('waiting_')
                  ? ('waiting' as const)
                  : ('running' as const),
          },
        }
      : {}),
  };
}

type TranscriptInput = Parameters<typeof desktopTranscript>[0];
type Transcript = ReturnType<typeof desktopTranscript>;

function sameRows<T>(before?: readonly T[], after?: readonly T[]) {
  return (
    before === after ||
    (!!before && before.length === after?.length && before.every((row, i) => row === after[i]))
  );
}

/** A change to any saved prose row or its source retires the grouped render proof. */
export class NativePlainHistory {
  private rows?: readonly Message[];
  private prefix?: object;

  read(rows: readonly Message[]) {
    if (this.rows === rows) return this.prefix;
    const prior = this.rows;
    this.rows = rows;
    const tailIndex = rows.length - 1;
    if (
      this.prefix &&
      prior?.length === rows.length &&
      rows.every(
        (row, index) =>
          row === prior[index] || (index === tailIndex && onlyReplyTextChanged(prior[index]!, row)),
      )
    )
      return this.prefix;
    const eligible = rows.every(
      (row, index) =>
        (row.role === 'user' || row.role === 'assistant') &&
        !row.originMessage &&
        !row.agentMessage &&
        !row.agentResult &&
        !row.compression &&
        !row.contentFormat &&
        !row.toolCalls?.length &&
        !row.inputKind &&
        (!row.outputBody ||
          (!row.outputBody.toolCallCount &&
            row.outputBody.reasoningBytes === '0' &&
            (row.outputBody.complete || (index === tailIndex && row.status === 'incomplete')))) &&
        (row.status === 'complete' || (index === tailIndex && row.status === 'incomplete')),
    );
    this.prefix = eligible ? {} : undefined;
    return this.prefix;
  }
}

/** Reuse the verified projection for identical facts or a plaintext update to its live tail. */
export class NativeTranscriptProjection {
  private previous?: {
    owner: unknown;
    boundary: string;
    replyRevision: number;
    facts: Omit<TranscriptInput, 'fullReply'>;
    transcript: Transcript;
    tailIndex: number;
  };

  project(
    owner: unknown,
    boundary: string,
    replyRevision: number,
    input: TranscriptInput,
  ): Transcript {
    const { fullReply, ...facts } = input;
    const previous = this.previous;
    const tail = input.messages.at(-1);
    const before = previous?.facts;
    if (
      previous &&
      before &&
      previous.owner === owner &&
      previous.boundary === boundary &&
      previous.replyRevision === replyRevision &&
      before.traceTurns === input.traceTurns &&
      before.historyLoading === input.historyLoading &&
      before.openingCommandId === input.openingCommandId &&
      before.storeId === input.storeId &&
      before.sessionId === input.sessionId &&
      before.failureNoticesSince === input.failureNoticesSince &&
      sameRows(before.runs, input.runs) &&
      sameRows(before.tools, input.tools) &&
      before.pendingToolMessages === input.pendingToolMessages &&
      sameRows(before.executions, input.executions) &&
      sameRows(before.compressionMessages, input.compressionMessages) &&
      sameRows(before.manualCompressionCommands, input.manualCompressionCommands) &&
      before.manualCompressionNotice === input.manualCompressionNotice &&
      before.compressionProgress === input.compressionProgress
    ) {
      if (sameRows(before.messages, input.messages)) return previous.transcript;
      if (
        previous.tailIndex !== -1 &&
        tail &&
        before.messages.length === input.messages.length &&
        before.messages.every((message, index) =>
          index === before.messages.length - 1
            ? onlyReplyTextChanged(message, tail)
            : message === input.messages[index],
        )
      ) {
        const row = previous.transcript.messages[previous.tailIndex]!;
        let transcript = previous.transcript;
        if (row.text !== tail.content) {
          const messages = transcript.messages.slice();
          messages[previous.tailIndex] = { ...row, text: tail.content };
          transcript = { ...transcript, messages };
        }
        this.previous = {
          owner,
          boundary,
          replyRevision,
          facts,
          transcript,
          tailIndex: previous.tailIndex,
        };
        return transcript;
      }
    }
    const transcript = desktopTranscript({ ...facts, fullReply });
    const tailIndex =
      tail?.role === 'assistant' && tail.status === 'incomplete'
        ? transcript.messages.findIndex(
            (row) => row.id === tail.id && row.role === 'assistant' && !row.finalReply,
          )
        : -1;
    this.previous = { owner, boundary, replyRevision, facts, transcript, tailIndex };
    return transcript;
  }

  clear() {
    this.previous = undefined;
  }
}
