import type { ModelOutputSnapshot } from '@kite-ai/client';
import {
  Button,
  Conversation,
  ConversationActivityContext,
  ReadingStateCache,
} from '@kite-ai/ui/desktop';
import { type ComponentProps, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { nativeChildSteeringEnvelope } from './background-bridge';
import type { NativeFileChangeDetail } from './file-changes-bridge';
import type { NativeBridge } from './native-bridge';
import { useNativeDiagnostics } from './native-diagnostics';
import { NativeDisplayCache } from './native-display-cache';
import { nativeChildActivity, type useNativeEnvironment } from './native-environment';
import { NativeOperationDiff } from './native-file-changes';
import type { NativeImagePreviews } from './native-image-previews';
import { NativeMessageText } from './native-message-text';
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
import type { NativeToolMessageFact } from './tool-messages-bridge';

export interface NativeChildDetailProps {
  child: ReturnType<typeof useNativeEnvironment>['child'];
  bridge?: NativeBridge;
  imagePreviews?: NativeImagePreviews;
  generation: number;
  storeId: string;
  sessionId: string;
  executionId?: string;
  reportFocus?: { requestId: number; runId?: string };
  onReportFocused?: (requestId: number) => void;
  onRetry?: () => void;
  executionUnconfirmed?: boolean;
  observationUnavailable?: boolean;
  readActive: boolean;
  writeClipboardText?: (text: string) => Promise<void>;
  renderTurnOutputs?: ComponentProps<typeof Conversation>['renderTurnOutputs'];
  turnOutputFacts?: (turnId: string) => readonly unknown[];
  onTitleChange: (title: string) => void;
  /** Owned by the parent so switching tabs retains bounded reading data, without hidden readers. */
  readingCache?: ReadingStateCache;
}

/** Presents only the exact admitted child; all bridge reads remain owned by the environment. */
export function NativeChildDetail({
  child,
  bridge,
  imagePreviews,
  generation,
  storeId,
  sessionId,
  executionId,
  reportFocus,
  onReportFocused,
  onRetry,
  executionUnconfirmed = false,
  observationUnavailable = false,
  readActive,
  writeClipboardText,
  renderTurnOutputs,
  turnOutputFacts,
  onTitleChange,
  readingCache,
}: NativeChildDetailProps) {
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
  const readingActive = readActive && !!facts && !facts.preview && !detail?.loading;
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
        return { ...message, content: body?.text ?? '补充指令' };
      }) ?? [],
    [parentSessionId, savedMessages, steeringDispatches],
  );
  const run = facts?.item.childRun;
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
  // Snapshot availability is not display admission: a closed reader shows only its preview.
  const [displayedReplies, setDisplayedReplies] = useState(
    () => new Map<string, { identity: string; snapshot: ModelOutputSnapshot; text: string }>(),
  );
  const currentReplies = useRef({
    readingKey,
    originals,
    outputs,
    readActive: activity.readActive,
  });
  currentReplies.current = { readingKey, originals, outputs, readActive: activity.readActive };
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
      facts?.preview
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
    [facts?.preview, messages, toolFactsByMessage],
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
            displayed.snapshot === outputs.get(message.id)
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
  const reasoningBodies = useRef(new NativeDisplayCache<NativeReasoningBody>());
  const operationDiffs = useRef(new NativeDisplayCache<NativeFileChangeDetail>());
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
  const models = useMemo(
    () =>
      groupNativeToolMessages(
        toolPresentation.current.project(
          readingKey,
          transcript.messages,
          [...(facts?.presentation?.tools ?? []), ...(facts?.presentation?.liveTools ?? [])],
          liveTools,
          undefined,
          pendingToolReceipts,
          undefined,
          { showPendingReceipts: true },
        ),
      ),
    [
      readingKey,
      transcript.messages,
      facts?.presentation?.tools,
      facts?.presentation?.liveTools,
      liveTools,
      pendingToolReceipts,
    ],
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
  const previewId =
    facts?.preview && savedReading?.follow !== false
      ? models.reduce<string | undefined>(
          (latest, message) =>
            (message.role === 'user' || message.role === 'assistant') &&
            message.presentation !== 'hidden' &&
            message.text.trim()
              ? message.id
              : latest,
          undefined,
        )
      : undefined;
  const focusMessage = useMemo<ComponentProps<typeof Conversation>['focusMessage']>(
    () =>
      reportId && reportFocus
        ? {
            messageId: reportId,
            reveal: () => true,
            onFocused: () => onReportFocused?.(reportFocus.requestId),
          }
        : previewId
          ? { messageId: previewId, reveal: () => true, moveFocus: false as const }
          : undefined,
    [onReportFocused, reportFocus, reportId, previewId],
  );
  const renderMessage = (
    model: Parameters<NonNullable<ComponentProps<typeof Conversation>['renderMessageContent']>>[0],
    open = true,
  ) => {
    const message = originals.get(model.id);
    if (!message) return null;
    if (message.deferredText && (model.shell || model.toolName === 'shell_execute')) return null;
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
    const snapshot = outputs.get(model.id);
    const identity = nativeReplyKey(readingKey, message);
    const publishDisplayed = (text: string | undefined, explicitClose = false) => {
      setDisplayedReplies((previous) => {
        const current = currentReplies.current;
        const original = current.originals.get(message.id);
        if (
          current.readingKey !== readingKey ||
          !original ||
          nativeReplyKey(readingKey, original) !== identity ||
          current.outputs.get(message.id) !== snapshot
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
              entry.snapshot === current.outputs.get(id)
            );
          }),
        );
        if (text === undefined || !snapshot) next.delete(message.id);
        else next.set(message.id, { identity, snapshot, text });
        if (
          next.size === previous.size &&
          [...next].every(([id, entry]) => {
            const before = previous.get(id);
            return (
              before?.identity === entry.identity &&
              before.snapshot === entry.snapshot &&
              before.text === entry.text
            );
          })
        )
          return previous;
        return next;
      });
    };
    return (
      <NativeModelOutputMessage
        key={JSON.stringify([generation, storeId, sessionId, message.id])}
        message={message}
        storeId={storeId}
        canReadRestoredOrigin
        verifiedSnapshot={snapshot}
        onContent={publishDisplayed}
        onClose={() => publishDisplayed(undefined, true)}
        onRead={
          snapshot
            ? async ({ signal }) => {
                signal.throwIfAborted();
                return snapshot;
              }
            : undefined
        }
      />
    );
  };
  const renderTools: NativeToolRenderer = (group, controls) =>
    renderNativeToolGroup(group, controls, {
      tools: facts?.presentation?.tools ?? [],
      targets: facts?.presentation?.fileTargets,
      renderFileChange: bridge
        ? (entry, open, openFile) => (
            <NativeOperationDiff
              scope={readingKey}
              receipt={originals.get(entry.messageId)}
              bridge={bridge}
              generation={generation}
              entry={entry}
              openFile={openFile}
              editor="vscode"
              open={open}
              cache={operationDiffs.current}
              child
            />
          )
        : undefined,
      retainedFact: (model) => toolPresentation.current.retainedFact(model),
      liveTools,
      executionUnconfirmed,
      observationUnavailable: !!detail?.error,
      diagnostics,
      metadataPending: pendingToolReceipts,
      renderOriginal: renderMessage,
      hasOriginal: (model) => {
        const message = originals.get(model.id);
        return (
          !!message &&
          !(message.deferredText && (model.shell || model.toolName === 'shell_execute'))
        );
      },
      renderImages: (model, fact, readOpen) =>
        fact?.images?.length ? renderImages(model.id, fact.images, readOpen) : null,
      hasDeferredText: (model) => !!originals.get(model.id)?.deferredText,
    });
  const unavailable =
    detail?.error ?? (observationUnavailable ? 'environment_unavailable' : undefined);
  const readError = unavailable ? (
    <div className="native-child-read-error" data-no-history={!facts || undefined}>
      <p role="alert">
        {facts ? '子 Agent 记录刷新失败。下方保留上次读取的内容。' : '无法读取子 Agent 记录。'}
      </p>
      {onRetry && detail?.executionId && (
        <Button
          variant="secondary"
          size="sm"
          disabled={!readActive || detail.loading}
          onClick={onRetry}
        >
          重新读取
        </Button>
      )}
      {diagnostics && <small>{unavailable}</small>}
    </div>
  ) : null;
  if (readError && !facts)
    return (
      <section className="native-child-detail" aria-label="子 Agent 详情">
        {readError}
      </section>
    );
  return (
    <section className="native-child-detail" aria-label="子 Agent 详情">
      {readError}
      {diagnostics && facts?.presentation?.unavailable && (
        <p role="alert">无法核对子会话轮次或工具状态，已保留原消息；后台将自动重新核对。</p>
      )}
      {diagnostics && facts && !facts.preview && (
        <p>
          已完整读取子日志至固定序号 {facts.upperSeq}，原子轮次{' '}
          {facts.item.childRun?.id ?? '尚未确认'}。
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
          loading={!facts}
          partialHistory={facts?.preview === true}
          retainedPresentation={!!facts && !!detail?.loading}
          selected
          connected
          initialReading={savedReading}
          saveReading={(state) => readings.save(readingKey, state)}
          focusMessage={focusMessage}
          renderMessageContent={renderMessage}
          renderTurnOutputs={renderTurnOutputs}
          renderMessageAttachments={(model) => renderImages(model.id)}
          renderToolActivity={renderTools}
          historyEntryFacts={
            turnOutputFacts || !renderTurnOutputs
              ? (rows, turnId) => [
                  bridge,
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
                      textHandlesByMessage.get(id),
                      imageHandlesByMessage.get(id),
                      toolFacts,
                      !!live && executionUnconfirmed,
                      !!live && !!detail?.error,
                    ];
                  }),
                  ...(turnId ? (turnOutputFacts?.(turnId) ?? []) : []),
                ]
              : undefined
          }
          traceTurns
          preserveReadingAnchor
          windowHistory
          renderReasoning={(model, open) => {
            const original = model.reasoningSource
              ? originals.get(model.reasoningSource)
              : undefined;
            const snapshot = original && outputs.get(original.id);
            return renderNativeReasoning({
              scope: readingKey,
              original,
              open,
              revision: snapshot?.bodyHash,
              cache: reasoningBodies.current,
              read:
                snapshot && activity.readActive
                  ? async (signal) => {
                      signal.throwIfAborted();
                      return snapshot.output.reasoning;
                    }
                  : undefined,
            });
          }}
          writeClipboardText={writeClipboardText}
        />
      </ConversationActivityContext>
    </section>
  );
}
