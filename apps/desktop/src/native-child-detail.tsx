import type { Message, ModelOutputSnapshot } from '@kite-ai/client';
import { InteractionCard, modelOutputTerminalObserved } from '@kite-ai/ui';
import {
  Conversation,
  ConversationActivityContext,
  getDesktopMarkdownParse,
  PromptMarkdown,
  ReadingStateCache,
  thinkingEffortLabel,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  type ComponentProps,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { childReplySource, nativeChildSteeringEnvelope } from './background-bridge';
import {
  NativeAgentCreationHistory,
  nativeAgentCreationBatches,
  projectNativeAgentGroups,
} from './native-agent-groups';
import type { NativeBridge } from './native-bridge';
import { useNativeDiagnostics } from './native-diagnostics';
import { NativeDisplayCache } from './native-display-cache';
import {
  nativeChildActivity,
  nativeChildReadingAvailable,
  type useNativeEnvironment,
} from './native-environment';
import { prepareAgentMarkdown } from './native-history-preparation';
import type { NativeImagePreviews } from './native-image-previews';
import { prepareNativeMarkdown } from './native-markdown';
import { NativeMessageText } from './native-message-text';
import { readNativeModelOutput, readNativeReasoning } from './native-model-output';
import { NativeModelOutputMessage } from './native-model-output-message';
import { type NativeReasoningBody, renderNativeReasoning } from './native-reasoning';
import {
  groupNativeToolMessages,
  liveToolMessages,
  NativeToolPresentation,
} from './native-tool-messages';
import { type NativeToolRenderer, renderNativeToolGroup } from './native-tool-renderer';
import { desktopTranscript, nativeReplyKey } from './native-transcript';
import { NativeUserImages } from './native-user-images';
import type { NativeOpeningOutputs } from './output-files-bridge';
import type { NativeToolMessageFact } from './tool-messages-bridge';

export interface NativeChildDetailProps {
  child: ReturnType<typeof useNativeEnvironment>['child'];
  bridge?: NativeBridge;
  previewScope?: { viewSelection: number; historyEpoch: number };
  imagePreviews?: NativeImagePreviews;
  generation: number;
  storeId: string;
  sessionId: string;
  executionId?: string;
  reportFocus?: { requestId: number; runId?: string };
  onReportFocused?: (requestId: number) => void;
  onOpeningNeedsHistory?: (sessionId: string, executionId: string, needed: boolean) => void;
  executionUnconfirmed?: boolean;
  readActive: boolean;
  writeClipboardText?: (text: string) => Promise<void>;
  renderTurnOutputs?: (
    turn: Parameters<NonNullable<ComponentProps<typeof Conversation>['renderTurnOutputs']>>[0],
    opening?: NativeOpeningOutputs,
  ) => ReactNode;
  turnOutputFacts?: (turnId: string, opening?: NativeOpeningOutputs) => readonly unknown[];
  onTitleChange: (title: string) => void;
  /** Owned by the parent so switching tabs retains bounded reading data, without hidden readers. */
  readingCache?: ReadingStateCache;
  outputCache?: ReturnType<typeof useNativeEnvironment>['childOutputs'];
}

/** Presents only the exact admitted child; all bridge reads remain owned by the environment. */
export function NativeChildDetail({
  child,
  bridge,
  previewScope,
  imagePreviews,
  generation,
  storeId,
  sessionId,
  executionId,
  reportFocus,
  onReportFocused,
  onOpeningNeedsHistory,
  executionUnconfirmed = false,
  readActive,
  writeClipboardText,
  renderTurnOutputs,
  turnOutputFacts,
  onTitleChange,
  readingCache,
  outputCache,
}: NativeChildDetailProps) {
  const uiText = useTranslation('activity');
  const common = useTranslation('common');

  const diagnostics = useNativeDiagnostics();
  const localReadings = useRef<ReadingStateCache | undefined>(undefined);
  localReadings.current ??= new ReadingStateCache();
  const readings = readingCache ?? localReadings.current;
  const detail =
    child?.sessionId === sessionId &&
    (executionId === undefined || child.executionId === executionId)
      ? child
      : undefined;
  const facts =
    detail?.facts?.session.id === sessionId &&
    detail.facts.item.execution.childSessionId === sessionId &&
    detail.facts.item.execution.originStoreId === storeId &&
    (executionId === undefined || detail.facts.item.execution.id === executionId)
      ? detail.facts
      : undefined;
  // An exact dispatch tab already has its title from the originating row.
  const title = executionId === undefined ? (facts?.session.title ?? detail?.title) : undefined;
  const readingActive = readActive && !!facts && nativeChildReadingAvailable(detail);
  const retainedActivity = useContext(ConversationActivityContext);
  const activity = useMemo(
    () => ({ ...retainedActivity, readActive: readingActive && retainedActivity.readActive }),
    [readingActive, retainedActivity],
  );
  useEffect(() => {
    if (title) onTitleChange(title);
  }, [title, onTitleChange]);
  const readingKey = JSON.stringify([generation, storeId, sessionId, executionId]);
  const failureNoticeWindow = useRef({ readingKey, since: Date.now() });
  if (failureNoticeWindow.current.readingKey !== readingKey)
    failureNoticeWindow.current = { readingKey, since: Date.now() };
  const failureNoticesSince = failureNoticeWindow.current.since;
  const savedMessages = facts?.messages;
  const openingOutputs = facts?.presentation?.openingOutputs;
  const savedOutputs = facts?.modelOutputs;
  const parentSessionId = facts?.item.session.id;
  const steeringFacts = facts?.presentation?.steering;
  const steeringDispatches = useMemo(
    () => new Map(steeringFacts?.map(({ messageId, dispatchId }) => [messageId, dispatchId])),
    [steeringFacts],
  );
  const messages = useMemo(
    () =>
      savedMessages?.map((message) => {
        const dispatchId = steeringDispatches.get(message.id);
        if (!dispatchId || !parentSessionId) return message;
        const body = nativeChildSteeringEnvelope(message.content, dispatchId, parentSessionId);
        return { ...message, content: body?.text ?? uiText('additionalInstructions') };
      }) ?? [],
    [uiText, parentSessionId, savedMessages, steeringDispatches],
  );
  const run = facts?.item.childRun;
  const dispatchModel = facts?.presentation?.dispatchModel;
  const model = dispatchModel && dispatchModel.runId === run?.id ? dispatchModel : undefined;
  const effort = model?.reasoningEffort && thinkingEffortLabel(model.reasoningEffort);
  const exactDispatchRun =
    executionId &&
    run?.sessionId === sessionId &&
    run.originStoreId === storeId &&
    run.originCommandId === `child-start-${executionId}`
      ? run
      : undefined;
  const assignment = exactDispatchRun
    ? messages.find(
        (message) =>
          message.role === 'user' &&
          message.status === 'complete' &&
          !message.originMessage &&
          message.runId === exactDispatchRun.id &&
          message.sessionId === sessionId &&
          message.sourceIds?.[0] === exactDispatchRun.originCommandId &&
          ((message.sourceIds.length === 2 && message.sourceIds[1] === executionId) ||
            (message.sourceIds.length === 1 &&
              message.inputKind === 'input.follow_up' &&
              message.originCommandId === exactDispatchRun.originCommandId)),
      )
    : undefined;
  const originals = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );
  const outputs = useMemo(
    () => new Map(savedOutputs?.map((output) => [output.messageId, output.snapshot])),
    [savedOutputs],
  );
  const modelHandles = useMemo(
    () =>
      new Map(
        facts?.presentation?.modelHandles?.map(({ messageId, handle }) => [messageId, handle]),
      ),
    [facts?.presentation?.modelHandles],
  );
  const localOutputs = useRef<NativeChildDetailProps['outputCache']>(undefined);
  localOutputs.current ??= new NativeDisplayCache();
  const verifiedBodies = outputCache ?? localOutputs.current;
  const openingInputIds = useMemo(
    () => new Set(facts?.openingInputs?.map(({ id }) => id)),
    [facts?.openingInputs],
  );
  // Snapshot availability is not display admission: a closed reader shows only its preview.
  const [displayedReplies, setDisplayedReplies] = useState(
    () =>
      new Map<string, { identity: string; evidence: ModelOutputSnapshot | string; text: string }>(),
  );
  const currentReplies = useRef({
    readingKey,
    originals,
    outputs,
    modelHandles,
    readActive: activity.readActive,
  });
  currentReplies.current = {
    readingKey,
    originals,
    outputs,
    modelHandles,
    readActive: activity.readActive,
  };
  const liveTools = useMemo(
    () =>
      liveToolMessages(
        facts?.presentation
          ? { storeId, session: facts.session, ...facts.presentation }
          : undefined,
        messages,
        executionUnconfirmed,
        facts?.presentation?.liveTools,
      ),
    [facts, storeId, messages, executionUnconfirmed],
  );
  const presentation = facts?.presentation;
  const toolFactsByMessage = useMemo(
    () => new Map(presentation?.tools.map((entry) => [entry.messageId, entry])),
    [presentation?.tools],
  );
  const pendingToolReceipts = useMemo(
    () =>
      facts?.preview || (facts?.historyCursor !== undefined && !facts.presentation?.unavailable)
        ? new Set(
            messages
              .filter(
                (message) =>
                  message.role === 'tool' &&
                  message.status === 'complete' &&
                  message.sourceIds?.length === 1 &&
                  !toolFactsByMessage.has(message.id),
              )
              .map(({ id }) => id),
          )
        : undefined,
    [
      facts?.preview,
      facts?.historyCursor,
      facts?.presentation?.unavailable,
      messages,
      toolFactsByMessage,
    ],
  );
  const fileTargetsByMessage = useMemo(
    () => new Map(presentation?.fileTargets?.map((entry) => [entry.messageId, entry])),
    [presentation?.fileTargets],
  );
  const textHandlesByMessage = useMemo(
    () => new Map(presentation?.textHandles?.map(({ messageId, handle }) => [messageId, handle])),
    [presentation?.textHandles],
  );
  const imageHandlesByMessage = useMemo(
    () => new Map(presentation?.imageHandles?.map(({ messageId, handle }) => [messageId, handle])),
    [presentation?.imageHandles],
  );
  const liveToolsByMessage = useMemo(
    () => new Map(liveTools.map((tool) => [tool.message.id, tool.execution])),
    [liveTools],
  );
  const transcript = useMemo(
    () =>
      desktopTranscript({
        messages,
        runs: facts?.presentation?.runs ?? [],
        tools: facts?.presentation?.tools ?? [],
        executions: facts?.presentation?.executions,
        compressionProgress:
          activity.readActive && !executionUnconfirmed
            ? facts?.presentation?.compressionProgress
            : undefined,
        storeId,
        sessionId,
        failureNoticesSince,
        historyLoading: facts?.preview === true,
        traceTurns: true,
        fullReply: (message) => {
          const displayed = displayedReplies.get(message.id);
          return displayed?.identity === nativeReplyKey(readingKey, message) &&
            displayed.evidence === (outputs.get(message.id) ?? modelHandles.get(message.id))
            ? displayed.text
            : undefined;
        },
      }),
    [
      facts,
      messages,
      storeId,
      sessionId,
      failureNoticesSince,
      outputs,
      modelHandles,
      readingKey,
      displayedReplies,
      activity.readActive,
      executionUnconfirmed,
    ],
  );
  const currentRun = transcript.turnActivity?.turnId;
  const deadline =
    exactDispatchRun &&
    currentRun === JSON.stringify(['native-run', storeId, sessionId, exactDispatchRun.id])
      ? exactDispatchRun.deadlineAt
      : undefined;
  const retainedThrough = !readingActive || detail?.error ? detail?.observedAt : undefined;
  const timerUntil = Math.min(deadline ?? Infinity, retainedThrough ?? Infinity);
  const toolPresentation = useRef(new NativeToolPresentation());
  const creationHistory = useRef(new NativeAgentCreationHistory());
  const creationBatches = useMemo(
    () =>
      creationHistory.current.retain(
        JSON.stringify([readingKey, facts?.session.contextSelectionId]),
        nativeAgentCreationBatches(presentation?.executions ?? [], storeId, sessionId),
      ),
    [readingKey, facts?.session.contextSelectionId, presentation?.executions, storeId, sessionId],
  );
  const creationKeys = useMemo(
    () =>
      new Set(
        creationBatches.flatMap(({ toolKeys }) => toolKeys.filter((key) => key !== undefined)),
      ),
    [creationBatches],
  );
  const reasoningBodies = useRef(new NativeDisplayCache<NativeReasoningBody>());
  const renderImages = (id: string, images?: NativeToolMessageFact['images'], readOpen = true) => {
    const message = originals.get(id);
    const handle = imageHandlesByMessage.get(id);
    return message && (handle || message.files?.length) && bridge && imagePreviews ? (
      <NativeUserImages
        key={message.id}
        bridge={bridge}
        previews={imagePreviews}
        generation={generation}
        viewSelection={0}
        historyEpoch={0}
        childHandle={handle}
        message={message}
        images={handle ? images : []}
        readAvailable={readOpen && activity.readActive && !!handle}
      />
    ) : null;
  };
  const projectedModels = useMemo(
    () =>
      groupNativeToolMessages(
        toolPresentation.current.project(
          readingKey,
          transcript.messages,
          [...(facts?.presentation?.tools ?? []), ...(facts?.presentation?.liveTools ?? [])],
          liveTools,
          undefined,
          pendingToolReceipts,
          creationKeys,
          {
            showPendingReceipts:
              facts?.presentation?.window !== true && facts?.historyCursor === undefined,
          },
        ),
      ),
    [
      readingKey,
      transcript.messages,
      facts?.presentation?.tools,
      facts?.presentation?.liveTools,
      liveTools,
      pendingToolReceipts,
      creationKeys,
      facts?.presentation?.window,
      facts?.historyCursor,
    ],
  );
  const agentGroups = useMemo(
    () =>
      projectNativeAgentGroups(projectedModels, {
        factFor: (row) =>
          toolFactsByMessage.get(row.id) ?? toolPresentation.current.retainedFact(row),
        messageFor: (row) => originals.get(row.id),
        activityFor: () => undefined,
        liveWaitTargets: new Map(
          projectedModels.flatMap((row) => {
            const ids = toolPresentation.current.retainedAgentWaitDispatchIds(row);
            return ids ? [[row.id, ids] as const] : [];
          }),
        ),
        batches: creationBatches,
        activeTurn: executionUnconfirmed ? undefined : currentRun,
      }),
    [
      creationBatches,
      currentRun,
      executionUnconfirmed,
      originals,
      projectedModels,
      toolFactsByMessage,
    ],
  );
  const models = agentGroups.messages;
  const pendingTraceToolTurns = toolPresentation.current.pendingTurns(
    transcript.messages,
    projectedModels,
    facts?.preview || detail?.loading ? pendingToolReceipts : undefined,
  );
  const reportId = useMemo(() => {
    const target = exactDispatchRun;
    if (
      !readActive ||
      !reportFocus ||
      !target ||
      !facts ||
      facts.preview ||
      target.isActive ||
      (reportFocus.runId !== undefined && reportFocus.runId !== target.id)
    )
      return undefined;
    const exact = (id: string) => {
      const message = originals.get(id);
      return (
        message?.sessionId === sessionId && message.runId === target.id && !message.originMessage
      );
    };
    const report = models.find((message) => message.finalReply && exact(message.id));
    if (report) return report.id;
    // An unsuccessful report can have no final child reply. Its own assignment
    // is still useful here, even when a later dispatch has produced a report.
    if (facts.item.execution.status !== 'succeeded')
      return (
        assignment?.id ?? models.find((message) => message.role === 'user' && exact(message.id))?.id
      );
    return undefined;
  }, [assignment, exactDispatchRun, facts, models, originals, readActive, reportFocus, sessionId]);
  useEffect(() => {
    if (
      !readingActive ||
      !reportFocus ||
      reportId ||
      !assignment ||
      (reportFocus.runId !== undefined && reportFocus.runId !== exactDispatchRun?.id)
    )
      return;
    // Opening a running child must not move the reader later when a report arrives.
    onReportFocused?.(reportFocus.requestId);
  }, [assignment, exactDispatchRun, onReportFocused, readingActive, reportFocus, reportId]);
  const savedReading = readings.get(readingKey);
  const focusMessage = useMemo<ComponentProps<typeof Conversation>['focusMessage']>(
    () =>
      reportId && reportFocus
        ? {
            messageId: reportId,
            reveal: () => true,
            onFocused: () => onReportFocused?.(reportFocus.requestId),
          }
        : undefined,
    [onReportFocused, reportFocus, reportId],
  );
  const modelRead = (message: Message, handle: string, signal: AbortSignal) => ({
    bridge: bridge!,
    generation,
    expectedStoreId: storeId,
    sessionId: message.originMessage?.sessionId ?? sessionId,
    executionId: message.outputBody!.executionId,
    childHandle: handle,
    signal,
    isCurrent: () => {
      const current = currentReplies.current;
      return (
        current.readActive &&
        current.readingKey === readingKey &&
        current.modelHandles.get(message.id) === handle
      );
    },
  });
  const renderMessage = (
    model: Parameters<NonNullable<ComponentProps<typeof Conversation>['renderMessageContent']>>[0],
    open = true,
  ) => {
    const message = originals.get(model.id);
    if (!message) return null;
    if (
      message.deferredText &&
      (model.shell || model.toolName === 'shell_execute') &&
      !toolFactsByMessage.get(model.id)?.deferredReceipt
    )
      return null;
    if (message.deferredText && !model.agentWait && bridge) {
      const steeringDispatch = steeringDispatches.get(message.id);
      const handle = textHandlesByMessage.get(message.id);
      if (handle)
        return (
          <NativeMessageText
            key={handle}
            bridge={bridge}
            generation={generation}
            storeId={storeId}
            message={message}
            childHandle={handle}
            available={activity.readActive}
            active={open}
            readOnOpen={message.role === 'tool'}
            toolOutput={message.role === 'tool'}
            automatic={message.role !== 'tool' && message.role !== 'user'}
            projectText={
              steeringDispatch && parentSessionId
                ? (text) =>
                    nativeChildSteeringEnvelope(text, steeringDispatch, parentSessionId)?.text
                : undefined
            }
          />
        );
    }
    if (
      message.role === 'user' &&
      !message.agentMessage &&
      !message.agentResult &&
      !message.outputBody &&
      message.contentFormat !== 'unsupported'
    )
      return model.text ? <PromptMarkdown text={model.text} files={message.files} /> : null;
    const snapshot = outputs.get(model.id);
    const handle = modelHandles.get(model.id);
    const evidence = snapshot ?? handle;
    const identity = nativeReplyKey(readingKey, message);
    const bodyKey = JSON.stringify([
      readingKey,
      facts?.session.contextSelectionId,
      message.id,
      message.runId,
      message.outputBody?.executionId,
    ]);
    const cached = handle && !snapshot ? verifiedBodies.get(bodyKey) : undefined;
    const verified =
      snapshot ??
      (cached && 'identity' in cached && cached.identity === identity
        ? cached.snapshot
        : undefined);
    const activeBody =
      !!handle &&
      !snapshot &&
      !message.originMessage &&
      message.role === 'assistant' &&
      message.status === 'incomplete' &&
      message.outputBody &&
      !message.outputBody.complete &&
      message.outputBody.readAvailability !== 'unsupported';
    const publishDisplayed = (text: string | undefined, explicitClose = false) => {
      // Only the shared verifier publishes full saved bodies here. Never cache
      // ephemeral reply.preview suffixes or promote old text to copy evidence.
      if (text && activeBody && currentReplies.current.modelHandles.get(message.id) === handle) {
        const previous = verifiedBodies.get(bodyKey);
        if (!previous || !('text' in previous) || previous.text !== text) {
          const tree = text.length >= 32768 ? getDesktopMarkdownParse(text) : undefined;
          verifiedBodies.set(bodyKey, { text, markdown: tree ? { text, tree } : undefined });
        }
      }
      setDisplayedReplies((previous) => {
        const current = currentReplies.current;
        const original = current.originals.get(message.id);
        if (
          current.readingKey !== readingKey ||
          !original ||
          nativeReplyKey(readingKey, original) !== identity ||
          (current.outputs.get(message.id) ?? current.modelHandles.get(message.id)) !== evidence
        )
          return previous;
        // Pausing retains the verified display; explicit dismissal must still revoke it.
        if (text === undefined && !current.readActive && !explicitClose) return previous;
        const next = new Map(
          [...previous].filter(([id, entry]) => {
            const owner = current.originals.get(id);
            return (
              owner &&
              entry.identity === nativeReplyKey(readingKey, owner) &&
              entry.evidence === (current.outputs.get(id) ?? current.modelHandles.get(id))
            );
          }),
        );
        if (text === undefined || !evidence) next.delete(message.id);
        else next.set(message.id, { identity, evidence, text });
        if (
          next.size === previous.size &&
          [...next].every(([id, entry]) => {
            const before = previous.get(id);
            return (
              before?.identity === entry.identity &&
              before.evidence === entry.evidence &&
              before.text === entry.text
            );
          })
        )
          return previous;
        return next;
      });
    };
    const terminalObserved = modelOutputTerminalObserved(
      message,
      presentation?.executions ?? [],
      presentation?.runs ?? [],
    );
    const source = childReplySource(message);
    return (
      <NativeModelOutputMessage
        childReply={message.role === 'assistant'}
        savedChildPrefix={
          activeBody && !detail?.error && cached && 'text' in cached ? cached : undefined
        }
        replyPreview={
          bridge &&
          activity.readActive &&
          previewScope &&
          !executionUnconfirmed &&
          !terminalObserved &&
          source?.sessionId === sessionId &&
          (message.status === 'incomplete' ||
            (message.status === 'complete' && message.outputBody?.complete))
            ? {
                bridge,
                scope: { ...source, ...previewScope, generation, expectedStoreId: storeId },
              }
            : undefined
        }
        key={JSON.stringify([generation, storeId, sessionId, message.id])}
        message={message}
        storeId={storeId}
        canReadRestoredOrigin
        verifiedSnapshot={verified}
        prioritizeViewport={!!handle && !verified}
        terminalObserved={terminalObserved}
        onContent={publishDisplayed}
        onClose={() => {
          verifiedBodies.delete(bodyKey);
          publishDisplayed(undefined, true);
        }}
        onRead={
          snapshot
            ? async ({ signal }) => {
                signal.throwIfAborted();
                return snapshot;
              }
            : handle && bridge && message.outputBody
              ? async ({ signal }) => {
                  const request = modelRead(message, handle, signal);
                  const body = await readNativeModelOutput(request);
                  // Warm the shared parser for large saved artifacts before the
                  // inline view hands over to the full body. Formatting is optional.
                  if (
                    (body.output.complete || activeBody) &&
                    body.output.content.length >= 32768 &&
                    typeof Worker !== 'undefined'
                  ) {
                    try {
                      await prepareNativeMarkdown(body.output.content, signal, (text, active) =>
                        prepareAgentMarkdown({ storeId, sessionId }, text, active),
                      );
                    } catch {
                      signal.throwIfAborted();
                    }
                  }
                  if (body.output.complete && request.isCurrent())
                    verifiedBodies.set(bodyKey, { identity, snapshot: body });
                  return body;
                }
              : undefined
        }
      />
    );
  };
  const renderTools: NativeToolRenderer = (group, controls) => {
    const row =
      group.length === 1 && group[0]?.toolName === 'planning.review' ? group[0] : undefined;
    const receipt = row && toolFactsByMessage.get(row.id);
    const review =
      receipt &&
      presentation?.reviews?.find(
        (card) =>
          card.executionId === receipt.executionId && card.runId === originals.get(row.id)?.runId,
      );
    if (review) return <InteractionCard interaction={review} inlinePlanReview />;
    return renderNativeToolGroup(group, controls, {
      tools: facts?.presentation?.tools ?? [],
      targets: facts?.presentation?.fileTargets,
      retainedFact: (model) => toolPresentation.current.retainedFact(model),
      retainsLiveRow: (model) => toolPresentation.current.retainsLiveRow(model),
      liveTools,
      agentGroups: agentGroups.creationGroups,
      agentOperations: agentGroups.operationGroups,
      activeTurn: currentRun,
      executionUnconfirmed,
      observationUnavailable: !!detail?.error,
      diagnostics,
      metadataPending: pendingToolReceipts,
      renderOriginal: renderMessage,
      hasOriginal: (model) => {
        const message = originals.get(model.id);
        return (
          !!message &&
          !(
            message.deferredText &&
            (model.shell || model.toolName === 'shell_execute') &&
            !toolFactsByMessage.get(model.id)?.deferredReceipt
          )
        );
      },
      renderImages: (model, fact, readOpen) =>
        fact?.images?.length ? renderImages(model.id, fact.images, readOpen) : null,
      hasDeferredText: (model) => !!originals.get(model.id)?.deferredText,
    });
  };
  return (
    <section className="native-child-detail" aria-label={uiText('childDetailSubagentDetails')}>
      {model && (
        <header className="native-child-model">
          <span
            className="native-child-model-name"
            title={common('namedModel', { name: common('modelName'), model: model.name })}
          >
            {model.name}
          </span>
          {effort && (
            <>
              <span aria-hidden="true">·</span>
              <span title={common('effortValue', { value: effort })}>{effort}</span>
            </>
          )}
        </header>
      )}
      {facts?.item.execution.status === 'outcome_unknown' && (
        <p className="native-child-terminal-status">{uiText('outcomeUnknown')}</p>
      )}
      {diagnostics && facts?.presentation?.unavailable && (
        <p role="alert">{uiText('childTurnsOrToolStatesUnverifiedMessages')}</p>
      )}
      {diagnostics && facts && !facts.preview && (
        <p>
          {uiText('fullChildLogLoadedThroughSequence')}
          {facts.upperSeq}
          {uiText('childDetailOriginalChildTurn')}{' '}
          {facts.item.childRun?.id ?? uiText('unconfirmed')}。
          {!executionUnconfirmed &&
            !detail?.loading &&
            !detail?.error &&
            nativeChildActivity(facts)}
        </p>
      )}
      <ConversationActivityContext value={activity}>
        <Conversation
          key={readingKey}
          messages={models}
          turnActivity={
            transcript.turnActivity
              ? {
                  ...transcript.turnActivity,
                  ...(Number.isFinite(timerUntil) ? { timerUntilMs: timerUntil } : {}),
                  executionUnconfirmed,
                  unavailable: !!detail?.error || facts?.presentation?.unavailable,
                }
              : undefined
          }
          loading={!facts && !detail?.error}
          historyStart={facts?.historyStart}
          openingInputIds={openingInputIds}
          earlierHistoryPending={facts?.preview === true && detail?.loading === true}
          onEarlierHistory={
            readingActive && facts?.beforeSeq && detail?.executionId
              ? () => onOpeningNeedsHistory?.(sessionId, detail.executionId!, true)
              : undefined
          }
          onOpeningNeedsHistory={(needed) => {
            if (readingActive && detail?.executionId)
              onOpeningNeedsHistory?.(sessionId, detail.executionId, needed);
          }}
          retainedPresentation={!!facts && !!detail?.loading}
          selected
          connected
          initialReading={savedReading}
          saveReading={(state) => readings.save(readingKey, state)}
          focusMessage={focusMessage}
          renderMessageContent={renderMessage}
          renderTurnOutputs={
            renderTurnOutputs && ((turn) => renderTurnOutputs(turn, openingOutputs))
          }
          renderMessageAttachments={(model) => renderImages(model.id)}
          renderToolActivity={renderTools}
          pendingTraceToolTurns={pendingTraceToolTurns}
          historyEntryFacts={
            turnOutputFacts || !renderTurnOutputs
              ? (rows, turnId) => [
                  bridge,
                  previewScope?.viewSelection,
                  previewScope?.historyEpoch,
                  readingKey,
                  readingActive,
                  imagePreviews,
                  diagnostics,
                  ...rows.flatMap((row) => {
                    const id = row.reasoningSource ?? row.id;
                    const live = row.role === 'tool' ? liveToolsByMessage.get(id) : undefined;
                    const toolFacts =
                      row.role === 'tool'
                        ? JSON.stringify([
                            toolFactsByMessage.get(id),
                            fileTargetsByMessage.get(id),
                            toolPresentation.current.retainedFact(row),
                            live,
                          ])
                        : undefined;
                    return [
                      originals.get(id),
                      outputs.get(id),
                      modelHandles.get(id),
                      textHandlesByMessage.get(id),
                      imageHandlesByMessage.get(id),
                      toolFacts,
                      !!live && executionUnconfirmed,
                      !!live && !!detail?.error,
                    ];
                  }),
                  ...(turnId ? (turnOutputFacts?.(turnId, openingOutputs) ?? []) : []),
                ]
              : undefined
          }
          traceTurns
          preserveReadingAnchor
          windowHistory
          messageNavigation
          emptyState={
            facts
              ? { title: uiText('noMessages'), detail: uiText('noHistoryToDisplayInThisChat') }
              : null
          }
          renderReasoning={(model, open) => {
            const original = model.reasoningSource
              ? originals.get(model.reasoningSource)
              : undefined;
            const snapshot = original && outputs.get(original.id);
            const handle = original && modelHandles.get(original.id);
            const runId = original?.originMessage ? original.originMessage.runId : original?.runId;
            return renderNativeReasoning({
              scope: readingKey,
              original,
              open,
              revision: snapshot?.bodyHash ?? handle,
              cache: reasoningBodies.current,
              snapshot: activity.readActive ? snapshot : undefined,
              read:
                snapshot && activity.readActive
                  ? async (signal) => {
                      signal.throwIfAborted();
                      return snapshot.output.reasoning;
                    }
                  : original?.outputBody && handle && runId && bridge && activity.readActive
                    ? (signal) =>
                        readNativeReasoning({ ...modelRead(original, handle, signal), runId })
                    : undefined,
            });
          }}
          writeClipboardText={writeClipboardText}
        />
      </ConversationActivityContext>
    </section>
  );
}
