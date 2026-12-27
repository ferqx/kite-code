import { type BackgroundExecutionItem, ClientError } from '@kite-ai/client';
import {
  type NativeBackgroundChild,
  nativeBackgroundPageBytes,
  nativeChildInlineWireLimit,
  nativeChildSteeringSource,
} from './background-bridge';
import { readNativeBodyChunks } from './native-body-chunks';
import type { NativeBridge } from './native-bridge';
import { decodeNativeChildHistory } from './native-child-history-decode';
import { nativeHistoryStart } from './native-history-pages';
import { nativeReasoningEffort } from './native-model-preference-bridge';
import { NativeAgentReadWorkers, type NativeReadWorkerScope } from './native-read-worker';
import {
  childShellJobMatches,
  nativeToolMessagePageBytes,
  presentableRun,
} from './tool-messages-bridge';

const decimal = (value: string) => {
  if (!/^(0|[1-9][0-9]*)$/.test(value) || BigInt(value) > 9223372036854775807n)
    throw new ClientError('background_identity_mismatch');
  return BigInt(value);
};
export type BackgroundRead = {
  bridge: NativeBridge;
  generation: number;
  storeId: string;
  signal: AbortSignal;
  isCurrent: () => boolean;
  environment?: { rootSessionId: string; viewSelection: number };
};

const childHistory = new NativeAgentReadWorkers<
  { bytes: ArrayBuffer; hash: string },
  { id: number; history?: NativeBackgroundChild; error?: string }
>(
  () =>
    new Worker(new URL('./native-child-history-worker.ts', import.meta.url), {
      type: 'module',
      name: 'kite-agent-history-decode',
    }),
  64 * 1024 * 1024,
);

async function readChildHistory(
  scope: NativeReadWorkerScope,
  bytes: ArrayBuffer,
  hash: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (bytes.byteLength < 256 * 1024 || typeof Worker === 'undefined')
    return decodeNativeChildHistory(bytes, hash, signal);
  try {
    const result = await childHistory.run(scope, { bytes, hash }, signal, 8000, {
      bytes: bytes.byteLength,
      transfer: [bytes],
    });
    if (!result.history) throw new ClientError(result.error ?? 'background_child_invalid');
    return result.history;
  } catch (error) {
    signal.throwIfAborted();
    // If the Worker never took ownership, the same verifier can still use these bytes.
    if (
      bytes.byteLength &&
      error instanceof ClientError &&
      error.code === 'native_read_worker_unavailable'
    )
      return decodeNativeChildHistory(bytes, hash, signal);
    throw error;
  }
}

export async function readNativeBackground(input: BackgroundRead) {
  const surface = input.environment ? { surface: 'environment' as const } : {};
  const readId = crypto.randomUUID(),
    items: BackgroundExecutionItem[] = [],
    ids = new Set<string>();
  let offset = 0,
    total: number | undefined,
    observationId: number | undefined,
    lastSeq = 0n;
  const close = () =>
    input.bridge
      .request({ method: 'background.close', generation: input.generation, readId, ...surface })
      .catch(() => undefined);
  const check = () => {
    input.signal.throwIfAborted();
    if (!input.isCurrent()) throw new ClientError('background_observation_changed');
  };
  const abort = () => {
    void close();
  };
  input.signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      check();
      const page = await input.bridge.request({
        method: offset ? 'background.next' : 'background.open',
        generation: input.generation,
        readId,
        ...surface,
      });
      check();
      if (
        !page ||
        !('readId' in page) ||
        page.kind !== 'background.page' ||
        page.viewGeneration !== input.generation ||
        page.storeId !== input.storeId ||
        page.readId !== readId ||
        (input.environment &&
          (page.rootSessionId !== input.environment.rootSessionId ||
            page.viewSelection !== input.environment.viewSelection)) ||
        !Number.isSafeInteger(page.observationId) ||
        page.observationId < 1 ||
        (observationId !== undefined && page.observationId !== observationId) ||
        !Number.isSafeInteger(page.total) ||
        page.total < 0 ||
        (total !== undefined && page.total !== total) ||
        !Array.isArray(page.entries) ||
        page.startIndex !== offset ||
        page.nextIndex !== offset + page.entries.length ||
        page.nextIndex > page.total ||
        page.complete !== (page.nextIndex === page.total) ||
        (!page.complete && !page.entries.length) ||
        page.entries.length > 200 ||
        new TextEncoder().encode(JSON.stringify(page)).byteLength > nativeBackgroundPageBytes
      )
        throw new ClientError('background_page_invalid');
      for (const item of page.entries) {
        if (
          decimal(item.seq) <= lastSeq ||
          ids.has(item.execution.id) ||
          item.execution.kind !== 'job' ||
          (item.sourceTool &&
            (item.sourceTool.id !== item.execution.parentExecutionId ||
              item.sourceTool.id === item.execution.id)) ||
          !item.execution.originStoreId ||
          item.execution.sessionId !== item.session.id ||
          item.execution.rootSessionId !== item.rootSession.id ||
          item.session.rootSessionId !== item.rootSession.id ||
          item.rootSession.parentSessionId !== null ||
          (input.environment && item.rootSession.id !== input.environment.rootSessionId) ||
          item.rootSession.rootSessionId !== item.rootSession.id ||
          item.session.workspaceId !== item.rootSession.workspaceId ||
          item.session.deletedAt !== null ||
          item.rootSession.deletedAt !== null ||
          (item.execution.childSessionId !== null &&
            (!item.childSession ||
              item.childSession.id !== item.execution.childSessionId ||
              item.childSession.parentSessionId !== item.session.id ||
              item.childSession.rootSessionId !== item.rootSession.id ||
              item.childSession.workspaceId !== item.session.workspaceId)) ||
          (item.childRun !== null &&
            (item.childRun.sessionId !== item.execution.childSessionId ||
              item.childRun.originCommandId !== `child-start-${item.execution.id}` ||
              item.childRun.originStoreId !== item.execution.originStoreId ||
              item.childRun.rootWorkCommandId !== item.execution.rootWorkCommandId ||
              item.childRun.rootWorkSeq !== item.execution.rootWorkSeq)) ||
          (item.run !== null &&
            (item.run.sessionId !== item.session.id ||
              item.run.originStoreId !== item.execution.originStoreId ||
              item.run.rootWorkCommandId !== item.execution.rootWorkCommandId ||
              item.run.rootWorkSeq !== item.execution.rootWorkSeq))
        )
          throw new ClientError('background_identity_mismatch');
        ids.add(item.execution.id);
        lastSeq = decimal(item.seq);
        items.push(item);
      }
      total = page.total;
      observationId = page.observationId;
      offset = page.nextIndex;
      if (page.complete) return { items, observationId, storeId: input.storeId };
    }
  } finally {
    input.signal.removeEventListener('abort', abort);
    await close();
  }
}

export async function readNativeBackgroundChild(
  input: BackgroundRead & {
    previous?: NativeBackgroundChild;
    incremental?: boolean;
    preview?: true;
    changes?: true;
    earlier?: { beforeSeq: string; upperSeq: string; contextSelectionId: string };
    deferredBodies?: true;
  } & (
      | { observationId: number; item: BackgroundExecutionItem; exact?: never }
      | {
          observationId?: never;
          item?: never;
          exact: { executionId: string; childSessionId: string };
          environment: NonNullable<BackgroundRead['environment']>;
        }
    ),
): Promise<NativeBackgroundChild> {
  const surface = input.environment ? { surface: 'environment' as const } : {};
  const previous = input.previous;
  const executionId = input.exact ? input.exact.executionId : input.item.execution.id;
  const childId = input.exact ? input.exact.childSessionId : input.item.execution.childSessionId;
  const expected = input.item ?? previous?.item;
  const changeCursor = input.changes ? previous?.historyCursor : undefined;
  if (input.changes && changeCursor === undefined)
    throw new ClientError('background_child_history_mismatch');
  // Recheck controls and receipts only for the loaded suffix. Standalone
  // opening inputs may precede it by thousands of rows.
  const windowStart =
    !input.changes &&
    input.deferredBodies &&
    input.environment &&
    previous?.historyStart === 'unconfirmed' &&
    previous.historyCursor !== undefined
      ? previous.beforeSeq
      : undefined;
  const incremental =
    !!windowStart ||
    !!(
      !input.changes &&
      input.incremental &&
      previous &&
      (!previous.preview || previous.historyStart === 'included') &&
      input.environment &&
      !previous.presentation?.unavailable
    );
  if (
    previous &&
    (previous.session.id !== childId ||
      previous.item.execution.id !== executionId ||
      previous.item.rootSession.id !==
        (input.environment?.rootSessionId ?? expected?.rootSession.id) ||
      previous.item.session.id !== expected?.session.id)
  )
    throw new ClientError('background_child_history_mismatch');
  const preview = !incremental && !!input.environment && input.preview === true;
  let afterSeq = '0';
  if (windowStart) {
    afterSeq = String(BigInt(windowStart) - 1n);
  } else if (incremental && previous) {
    const activeRuns = new Set(
      previous.presentation?.runs.filter((run) => run.isActive).map((run) => run.id),
    );
    const receiptKey = (message: NativeBackgroundChild['messages'][number], callId: string) =>
      JSON.stringify([
        message.originMessage?.storeId,
        message.originMessage?.sessionId ?? message.sessionId,
        message.originMessage ? message.originMessage.runId : message.runId,
        callId,
      ]);
    const receipts = new Set(
      previous.messages.flatMap((message) =>
        message.role === 'tool' && message.status === 'complete' && message.toolCallId
          ? [receiptKey(message, message.toolCallId)]
          : [],
      ),
    );
    for (const message of previous.messages) {
      if (
        (!message.originMessage && message.runId !== null && activeRuns.has(message.runId)) ||
        message.status !== 'complete' ||
        (message.outputBody && !message.outputBody.complete) ||
        message.toolCalls?.some((call) => !receipts.has(receiptKey(message, call.id)))
      )
        break;
      afterSeq = message.seq;
    }
  }
  const readId = crypto.randomUUID();
  const close = () =>
    input.bridge
      .request({
        method: 'background.child.close',
        generation: input.generation,
        readId,
        ...surface,
      })
      .catch(() => undefined);
  const check = () => {
    input.signal.throwIfAborted();
    if (!input.isCurrent()) throw new ClientError('background_observation_changed');
  };
  const abort = () => {
    void close();
  };
  input.signal.addEventListener('abort', abort, { once: true });
  try {
    check();
    const opened = await input.bridge.request({
      method: 'background.child.open',
      generation: input.generation,
      ...(input.earlier ? { earlier: input.earlier } : {}),
      ...(input.deferredBodies ? { deferredBodies: true as const } : {}),
      ...(changeCursor !== undefined
        ? {
            changes: {
              afterCursor: changeCursor,
              contextSelectionId: previous!.session.contextSelectionId,
            },
          }
        : incremental
          ? { cursor: { afterSeq, contextSelectionId: previous!.session.contextSelectionId } }
          : preview
            ? { preview: true as const }
            : {}),
      executionId,
      readId,
      ...(input.exact
        ? {
            surface: 'environment' as const,
            target: { ...input.environment, childSessionId: input.exact.childSessionId },
          }
        : { ...surface, observationId: input.observationId }),
    });
    check();
    if (
      !opened ||
      !('readId' in opened) ||
      opened.kind !== 'background.child.opened' ||
      opened.readId !== readId ||
      (input.environment &&
        (opened.rootSessionId !== input.environment.rootSessionId ||
          opened.viewSelection !== input.environment.viewSelection)) ||
      opened.viewGeneration !== input.generation ||
      opened.storeId !== input.storeId ||
      (input.exact
        ? !Number.isSafeInteger(opened.observationId) || opened.observationId < 1
        : opened.observationId !== input.observationId) ||
      opened.executionId !== executionId ||
      opened.childSessionId !== childId ||
      (expected?.childRun && opened.childRunId !== expected.childRun.id) ||
      typeof opened.wireBytes !== 'string' ||
      !/^[1-9][0-9]*$/.test(opened.wireBytes) ||
      BigInt(opened.wireBytes) > BigInt(Number.MAX_SAFE_INTEGER) ||
      !/^[a-f0-9]{64}$/.test(opened.wireHash)
    )
      throw new ClientError('background_child_invalid');
    const byteLength = Number(opened.wireBytes);
    const inline = opened.inlineWire;
    if (
      inline !== undefined &&
      (!(inline instanceof ArrayBuffer) ||
        inline.byteLength !== byteLength ||
        inline.byteLength > nativeChildInlineWireLimit)
    )
      throw new ClientError('background_child_invalid');
    const bytes =
      inline ??
      (
        await readNativeBodyChunks({
          byteLength,
          readId,
          kind: 'background.child.chunk',
          read: (offset, limit) =>
            input.bridge.request({
              method: 'background.child.read',
              generation: input.generation,
              readId,
              offset,
              limit,
              ...surface,
            }),
          check,
          invalid: () => new ClientError('background_child_chunk_invalid'),
        })
      ).buffer;
    const body = await readChildHistory(
      { storeId: input.storeId, sessionId: childId },
      bytes,
      opened.wireHash,
      input.signal,
    );
    check();
    const item = body.item;
    if (
      item.execution.id !== executionId ||
      item.execution.childSessionId !== childId ||
      item.execution.sessionId !== item.session.id ||
      item.execution.rootSessionId !== item.rootSession.id ||
      item.rootSession.id !== (input.environment?.rootSessionId ?? expected?.rootSession.id) ||
      (expected &&
        (item.execution.originStoreId !== expected.execution.originStoreId ||
          item.execution.rootWorkCommandId !== expected.execution.rootWorkCommandId ||
          item.execution.rootWorkSeq !== expected.execution.rootWorkSeq ||
          item.execution.parentExecutionId !== expected.execution.parentExecutionId ||
          item.session.id !== expected.session.id ||
          item.session.workspaceId !== expected.session.workspaceId)) ||
      (item.childRun?.id ?? null) !== opened.childRunId ||
      (item.childRun !== null &&
        (item.childRun.sessionId !== childId ||
          item.childRun.originCommandId !== `child-start-${executionId}` ||
          item.childRun.originStoreId !== item.execution.originStoreId ||
          item.childRun.rootWorkCommandId !== item.execution.rootWorkCommandId ||
          item.childRun.rootWorkSeq !== item.execution.rootWorkSeq)) ||
      body.session.id !== childId ||
      body.session.parentSessionId !== item.session.id ||
      body.session.rootSessionId !== item.rootSession.id ||
      body.session.workspaceId !== item.session.workspaceId ||
      !Array.isArray(body.messages) ||
      !Array.isArray(body.modelOutputs)
    )
      throw new ClientError('background_child_invalid');
    if (
      preview
        ? body.preview !== true ||
          body.control ||
          body.modelOutputs.length > 0 ||
          (body.presentation &&
            Object.keys(body.presentation).some(
              (key) =>
                key !== 'runs' &&
                key !== 'tools' &&
                key !== 'executions' &&
                key !== 'dispatchModel' &&
                !(
                  body.presentation?.window === true &&
                  (key === 'window' ||
                    key === 'textHandles' ||
                    (input.deferredBodies &&
                      (key === 'modelHandles' || key === 'imageHandles' || key === 'steering')) ||
                    key === 'reviews' ||
                    key === 'openingOutputs')
                ),
            ))
        : body.preview !== undefined
    )
      throw new ClientError('background_child_history_mismatch');
    if (
      body.historyStart !== undefined ||
      (body.beforeSeq !== undefined &&
        (!preview ||
          body.presentation?.window !== true ||
          (body.beforeSeq !== null &&
            (typeof body.beforeSeq !== 'string' ||
              !body.messages.some((message) => message?.seq === body.beforeSeq)))))
    )
      throw new ClientError('background_child_history_mismatch');
    if (
      input.earlier &&
      (body.presentation?.window !== true ||
        body.upperSeq !== input.earlier.upperSeq ||
        body.session.contextSelectionId !== input.earlier.contextSelectionId ||
        body.messages.some((message) => decimal(message.seq) >= decimal(input.earlier!.beforeSeq)))
    )
      throw new ClientError('background_child_history_mismatch');
    if (!incremental && body.afterSeq !== undefined)
      throw new ClientError('background_child_history_mismatch');
    if (incremental && body.afterSeq !== '0' && body.afterSeq !== afterSeq)
      throw new ClientError('background_child_history_mismatch');
    if (body.afterSeq !== undefined && decimal(body.afterSeq) > decimal(body.upperSeq))
      throw new ClientError('background_child_history_mismatch');
    if (body.historyCursor !== undefined) decimal(body.historyCursor);
    const changes = body.changes;
    if (changeCursor !== undefined) {
      if (
        !changes ||
        body.control ||
        body.preview ||
        changes.afterCursor !== changeCursor ||
        body.session.contextSelectionId !== previous!.session.contextSelectionId ||
        body.historyCursor === undefined ||
        decimal(body.historyCursor) < decimal(changeCursor) ||
        decimal(body.historyCursor) > decimal(changes.upperCursor) ||
        !Array.isArray(changes.removedIds) ||
        changes.removedIds.some((id) => typeof id !== 'string' || !id) ||
        new Set(changes.removedIds).size !== changes.removedIds.length ||
        (body.historyCursor === changeCursor &&
          (changes.upperCursor !== changeCursor ||
            body.messages.length ||
            changes.removedIds.length))
      )
        throw new ClientError('background_child_history_mismatch');
    } else if (changes) throw new ClientError('background_child_history_mismatch');
    let lastSeq = decimal(body.afterSeq ?? '0');
    if (body.control) {
      const runs = body.control.runs;
      if (
        !Array.isArray(runs) ||
        !Array.isArray(body.control.executions) ||
        new Set(runs.map((run) => run.id)).size !== runs.length ||
        runs.some(
          (run) =>
            run.carrierExecutionId !== executionId ||
            run.sessionId !== childId ||
            run.originStoreId !== item.execution.originStoreId ||
            run.rootWorkCommandId !== item.execution.rootWorkCommandId ||
            run.rootWorkSeq !== item.execution.rootWorkSeq,
        ) ||
        body.control.executions.some(
          (execution) =>
            execution.sessionId !== childId ||
            execution.originStoreId !== item.execution.originStoreId ||
            execution.rootWorkCommandId !== item.execution.rootWorkCommandId ||
            execution.rootWorkSeq !== item.execution.rootWorkSeq ||
            !runs.some((run) => run.id === execution.runId),
        )
      )
        throw new ClientError('background_child_binding_changed');
    }
    const messages = new Map<string, NativeBackgroundChild['messages'][number]>();
    for (const message of body.messages) {
      if (
        message.sessionId !== childId ||
        decimal(message.seq) <= lastSeq ||
        decimal(message.seq) > decimal(body.upperSeq) ||
        messages.has(message.id)
      )
        throw new ClientError('background_child_history_mismatch');
      lastSeq = decimal(message.seq);
      messages.set(message.id, message);
    }
    if (body.openingInputs !== undefined) {
      if (!preview || input.earlier || !body.beforeSeq || !Array.isArray(body.openingInputs))
        throw new ClientError('background_child_history_mismatch');
      let previousSeq = 0n;
      for (const message of body.openingInputs) {
        const seq = decimal(message.seq);
        if (
          message.sessionId !== childId ||
          message.role !== 'user' ||
          message.status !== 'complete' ||
          messages.has(message.id) ||
          seq <= previousSeq ||
          seq >= decimal(body.beforeSeq)
        )
          throw new ClientError('background_child_history_mismatch');
        previousSeq = seq;
        messages.set(message.id, message);
      }
    }
    if (changes?.removedIds.some((id) => messages.has(id)))
      throw new ClientError('background_child_history_mismatch');
    if (body.presentation) {
      const { runs, tools, executions } = body.presentation;
      const byId = new Map(Array.isArray(executions) ? executions.map((e) => [e.id, e]) : []);
      if (
        !Array.isArray(runs) ||
        !Array.isArray(tools) ||
        !Array.isArray(executions) ||
        new Set(runs.map((run) => run.id)).size !== runs.length ||
        new Set(tools.map((tool) => tool.messageId)).size !== tools.length ||
        byId.size !== executions.length ||
        runs.some((run) => !presentableRun(run, input.storeId, childId!)) ||
        tools.some((tool) => {
          const message = messages.get(tool.messageId);
          return (
            message?.role !== 'tool' ||
            message.status !== 'complete' ||
            message.sourceIds?.length !== 1 ||
            message.sourceIds[0] !== tool.executionId
          );
        }) ||
        executions.some((execution) =>
          execution.kind === 'job'
            ? !childShellJobMatches(execution, byId.get(execution.parentExecutionId ?? ''))
            : (execution.kind !== 'tool' &&
                (execution.kind !== 'model' || execution.parentExecutionId !== null)) ||
              execution.sessionId !== childId ||
              execution.originStoreId !== input.storeId ||
              !runs.some((run) => run.id === execution.runId),
        )
      )
        throw new ClientError('background_child_history_mismatch');
      const model = body.presentation.dispatchModel;
      if (model) {
        if (
          !item.childRun ||
          model.runId !== item.childRun.id ||
          typeof model.name !== 'string' ||
          !model.name.trim()
        )
          delete body.presentation.dispatchModel;
        else if (
          model.reasoningEffort !== undefined &&
          !nativeReasoningEffort(model.reasoningEffort)
        )
          delete model.reasoningEffort;
      }
      const opening = body.presentation.openingOutputs;
      if (
        opening !== undefined &&
        (!preview ||
          !opening ||
          opening.storeId !== input.storeId ||
          opening.sessionId !== childId ||
          opening.rootSessionId !== item.rootSession.id ||
          typeof opening.snapshotCursor !== 'string' ||
          !/^(0|[1-9][0-9]*)$/.test(opening.snapshotCursor) ||
          !Array.isArray(opening.pages) ||
          opening.pages.length > 16 ||
          opening.pages.some(
            (page) =>
              !page ||
              page.child !== undefined ||
              page.sessionId !== childId ||
              page.turnRunId !== page.runId ||
              !runs.some((run) => run.id === page.runId) ||
              !Array.isArray(page.items) ||
              page.items.length > 6 ||
              page.items.some(
                (file) =>
                  !file ||
                  file.storeId !== input.storeId ||
                  file.sessionId !== childId ||
                  file.ownerRunId !== page.runId,
              ),
          ))
      )
        delete body.presentation.openingOutputs;
      const reviews = body.presentation.reviews;
      if (
        reviews !== undefined &&
        (!Array.isArray(reviews) ||
          new Set(reviews.map((review) => review?.id)).size !== reviews.length ||
          reviews.some(
            (review) =>
              review?.kind !== 'plan_review' ||
              review.definitionId !== 'planning.review' ||
              review.definitionVersion !== '1' ||
              !['answered', 'cancelled'].includes(review.state) ||
              review.sessionId !== childId ||
              review.originStoreId !== input.storeId ||
              !tools.some(
                (tool) =>
                  tool.definitionId === review.definitionId &&
                  tool.definitionVersion === review.definitionVersion &&
                  tool.executionId === review.executionId &&
                  messages.get(tool.messageId)?.runId === review.runId,
              ),
          ))
      )
        throw new ClientError('background_child_history_mismatch');
      const targets = body.presentation.fileTargets;
      const compression = body.presentation.compressionProgress;
      if (
        compression !== undefined &&
        (!compression ||
          !['preparing', 'summarizing', 'validating'].includes(compression.phase) ||
          (compression.executionId !== undefined && typeof compression.executionId !== 'string') ||
          !runs.some(
            (run) =>
              run.id === compression.runId &&
              run.isActive &&
              run.originStoreId === compression.originStoreId,
          ))
      )
        throw new ClientError('background_child_history_mismatch');
      if (
        targets !== undefined &&
        (!Array.isArray(targets) ||
          new Set(targets.map((target) => target?.messageId)).size !== targets.length ||
          targets.some(
            (target) =>
              !target ||
              !/^[a-f0-9]{64}$/.test(target.changeId) ||
              target.openable !== false ||
              (target.snapshot !== undefined &&
                (target.snapshot !== true || target.preview !== 'available')) ||
              !['read', 'write', 'edit'].includes(target.operation ?? '') ||
              !['available', 'unavailable'].includes(target.preview) ||
              typeof target.path !== 'string' ||
              !tools.some(
                (tool) => tool.messageId === target.messageId && tool.status === 'succeeded',
              ) ||
              (target.diffCounts &&
                [target.diffCounts.added, target.diffCounts.removed].some(
                  (count) => !Number.isSafeInteger(count) || count < 0 || count > 400,
                )),
          ))
      )
        throw new ClientError('background_child_history_mismatch');
      const liveTools = body.presentation.liveTools;
      const steering = body.presentation.steering;
      if (
        steering !== undefined &&
        (!Array.isArray(steering) ||
          new Set(steering.map((entry) => entry?.messageId)).size !== steering.length ||
          steering.some((entry) => {
            const message = entry && messages.get(entry.messageId);
            return (
              !message ||
              !nativeChildSteeringSource(message) ||
              !entry.dispatchId ||
              !runs.some(
                (run) =>
                  run.id === message.runId &&
                  run.originCommandId === `child-start-${entry.dispatchId}`,
              )
            );
          }))
      )
        throw new ClientError('background_child_history_mismatch');
      const textHandles = body.presentation.textHandles;
      const modelHandles = body.presentation.modelHandles;
      if (
        modelHandles !== undefined &&
        (!input.deferredBodies ||
          !Array.isArray(modelHandles) ||
          new Set(modelHandles.map((entry) => entry?.messageId)).size !== modelHandles.length ||
          modelHandles.some((entry) => {
            const message = entry && messages.get(entry.messageId);
            return (
              !entry ||
              !/^[a-f0-9]{64}$/.test(entry.handle) ||
              message?.role !== 'assistant' ||
              !message.outputBody ||
              message.outputBody.readAvailability === 'unsupported' ||
              message.contentFormat === 'unsupported'
            );
          }))
      )
        throw new ClientError('background_child_history_mismatch');
      if (
        textHandles !== undefined &&
        (!Array.isArray(textHandles) ||
          new Set(textHandles.map((entry) => entry?.messageId)).size !== textHandles.length ||
          textHandles.some(
            (entry) =>
              !entry ||
              !/^[a-f0-9]{64}$/.test(entry.handle) ||
              !messages.get(entry.messageId)?.deferredText,
          ))
      )
        throw new ClientError('background_child_history_mismatch');
      const imageHandles = body.presentation.imageHandles;
      if (
        imageHandles !== undefined &&
        (!Array.isArray(imageHandles) ||
          new Set(imageHandles.map((entry) => entry?.messageId)).size !== imageHandles.length ||
          imageHandles.some(
            (entry) =>
              !entry ||
              !/^[a-f0-9]{64}$/.test(entry.handle) ||
              !(
                messages.get(entry.messageId)?.images?.length ||
                tools.some((tool) => tool.messageId === entry.messageId && tool.images?.length)
              ),
          ))
      )
        throw new ClientError('background_child_history_mismatch');
      if (liveTools !== undefined) {
        if (
          !Array.isArray(liveTools) ||
          liveTools.some((fact) => !fact || typeof fact !== 'object') ||
          new Set(liveTools.map((fact) => fact.executionId)).size !== liveTools.length
        )
          throw new ClientError('background_child_history_mismatch');
        let commandBytes = tools.reduce(
          (bytes, fact) =>
            bytes +
            (fact.shellInput?.command === undefined
              ? 0
              : new TextEncoder().encode(JSON.stringify(fact.shellInput.command)).byteLength),
          0,
        );
        for (const fact of liveTools) {
          const execution = executions.find((entry) => entry.id === fact.executionId);
          const shell = fact.shellInput;
          const source = fact.inputSource;
          if (
            execution?.kind !== 'tool' ||
            !runs.some((run) => run.id === execution.runId && run.isActive) ||
            fact.messageId !== `native-execution:${execution.id}` ||
            fact.definitionVersion !== '1' ||
            !['shell.execute', 'shell.launch', 'shell.read', 'shell.wait', 'shell.stop'].includes(
              fact.definitionId,
            ) ||
            fact.definitionId !== execution.definitionId ||
            fact.definitionVersion !== execution.definitionVersion ||
            fact.status !== execution.status ||
            fact.resultRevision !== execution.resultRevision ||
            !source ||
            source.storeId !== input.storeId ||
            source.sessionId !== childId ||
            source.runId !== execution.runId ||
            typeof source.toolCallId !== 'string' ||
            !source.toolCallId ||
            Object.keys(fact).some(
              (key) =>
                ![
                  'messageId',
                  'executionId',
                  'definitionId',
                  'definitionVersion',
                  'status',
                  'resultRevision',
                  'target',
                  'shellInput',
                  'inputSource',
                ].includes(key),
            ) ||
            (fact.target !== undefined &&
              (typeof fact.target !== 'string' || [...fact.target].length > 4097)) ||
            !shell ||
            Object.keys(shell).some(
              (key) =>
                !['operation', 'shellId', 'command', 'commandOffset', 'commandNextOffset'].includes(
                  key,
                ),
            ) ||
            (shell.operation !== fact.definitionId.slice('shell.'.length) &&
              !(fact.definitionId === 'shell.execute' && shell.operation === 'launch')) ||
            (shell.shellId !== undefined && typeof shell.shellId !== 'string') ||
            (shell.command === undefined
              ? shell.commandOffset !== undefined || shell.commandNextOffset !== undefined
              : typeof shell.command !== 'string' ||
                !shell.command ||
                [...shell.command].length > 262144 ||
                !['execute', 'launch'].includes(shell.operation) ||
                shell.commandOffset !== 0 ||
                shell.commandNextOffset !== null)
          )
            throw new ClientError('background_child_history_mismatch');
          if (shell.command !== undefined)
            commandBytes += new TextEncoder().encode(JSON.stringify(shell.command)).byteLength;
        }
        if (commandBytes > nativeToolMessagePageBytes)
          throw new ClientError('background_child_history_mismatch');
      }
    }
    const outputs = new Set<string>();
    for (const entry of body.modelOutputs) {
      const message = messages.get(entry.messageId),
        snapshot = entry.snapshot;
      if (
        !message?.outputBody ||
        outputs.has(entry.messageId) ||
        snapshot.storeId !== input.storeId ||
        snapshot.rootSessionId !== item.rootSession.id ||
        snapshot.sessionId !== (message.originMessage?.sessionId ?? childId) ||
        snapshot.executionId !== message.outputBody.executionId ||
        snapshot.runId !== (message.originMessage ? message.originMessage.runId : message.runId) ||
        snapshot.output.complete !== message.outputBody.complete ||
        snapshot.contentBytes !== message.outputBody.contentBytes ||
        snapshot.reasoningBytes !== message.outputBody.reasoningBytes ||
        snapshot.output.toolCalls.length !== message.outputBody.toolCallCount
      )
        throw new ClientError('background_child_history_mismatch');
      outputs.add(entry.messageId);
    }
    const deferredModels = new Set(
      body.presentation?.modelHandles?.map(({ messageId }) => messageId),
    );
    for (const message of body.messages)
      if (
        !preview &&
        message.outputBody &&
        message.outputBody.readAvailability !== 'unsupported' &&
        message.contentFormat !== 'unsupported' &&
        !outputs.has(message.id) &&
        !deferredModels.has(message.id)
      )
        throw new ClientError('background_child_history_mismatch');
    if (incremental && previous && body.afterSeq !== '0') {
      if (
        body.afterSeq === undefined ||
        body.session.contextSelectionId !== previous.session.contextSelectionId
      )
        throw new ClientError('background_child_history_mismatch');
      if (windowStart) {
        body.beforeSeq = windowStart;
        body.openingInputs = previous.openingInputs;
      }
      const prefix = previous.messages.filter(
        (message) => decimal(message.seq) <= decimal(body.afterSeq!),
      );
      const ids = new Set(prefix.map((message) => message.id));
      if (body.messages.some((message) => ids.has(message.id)))
        throw new ClientError('background_child_history_mismatch');
      body.messages = [...prefix, ...body.messages];
      body.modelOutputs = [
        ...previous.modelOutputs.filter((entry) => ids.has(entry.messageId)),
        ...body.modelOutputs,
      ];
      if (body.presentation) {
        body.presentation.tools = [
          ...(previous.presentation?.tools.filter((tool) => ids.has(tool.messageId)) ?? []),
          ...body.presentation.tools,
        ];
        body.presentation.fileTargets = [
          ...(previous.presentation?.fileTargets?.filter((entry) => ids.has(entry.messageId)) ??
            []),
          ...(body.presentation.fileTargets ?? []),
        ];
        body.presentation.textHandles = [
          ...(previous.presentation?.textHandles?.filter((entry) => ids.has(entry.messageId)) ??
            []),
          ...(body.presentation.textHandles ?? []),
        ];
        if (previous.presentation?.modelHandles || body.presentation.modelHandles)
          body.presentation.modelHandles = [
            ...(previous.presentation?.modelHandles?.filter((entry) => ids.has(entry.messageId)) ??
              []),
            ...(body.presentation.modelHandles ?? []),
          ];
        body.presentation.imageHandles = [
          ...(previous.presentation?.imageHandles?.filter((entry) => ids.has(entry.messageId)) ??
            []),
          ...(body.presentation.imageHandles ?? []),
        ];
        if (previous.presentation?.steering || body.presentation.steering)
          body.presentation.steering = [
            ...(previous.presentation?.steering?.filter((entry) => ids.has(entry.messageId)) ?? []),
            ...(body.presentation.steering ?? []),
          ];
        body.presentation.runs = [
          ...new Map([
            ...(previous.presentation?.runs
              .filter((run) => !run.isActive)
              .map((run) => [run.id, run] as const) ?? []),
            ...body.presentation.runs.map((run) => [run.id, run] as const),
          ]).values(),
        ];
      }
    }
    if (!changes)
      body.historyStart =
        preview || body.beforeSeq ? nativeHistoryStart(body.beforeSeq) : 'included';
    return body;
  } finally {
    input.signal.removeEventListener('abort', abort);
    await close();
  }
}
