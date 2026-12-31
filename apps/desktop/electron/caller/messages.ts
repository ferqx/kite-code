import { type AgentClient, ClientError, type Message } from '@kite-ai/client';
import { isOrdinaryNativeApproval } from '../../src/native-approval-priority';
import type { NativeRequest, NativeResult } from '../../src/native-bridge';
import { recentConversationWindowRows, recentHistoryAfterSeq } from '../../src/native-bridge';
import { callerCanonical, callerTextDigest } from '../caller-journal';
import {
  nativeConversationOpening,
  nativeConversationWindow,
  verifyNativeConversationWindow,
} from '../conversation-window';
import { nativePlanWriteFile } from '../tool-message-fact';
import { commandsWithoutWorkspace } from './contracts';
import type { NativeCaller } from './core';
import { previewUploadId } from './reference-inputs';
import type { RequestContext } from './request';
import { invokeSubmission } from './submission';

function observeRetryHistory(caller: NativeCaller) {
  const history = caller.modelRetryHistory;
  if (history?.epoch === caller.historyEpoch) caller.observedModelRetryHistory(history.view);
}

export function withReferenceSpans(caller: NativeCaller, rows: readonly Message[]) {
  const server = caller.client.serverInfo;
  const { storeId, subjectId } = server ?? {};
  if (!storeId || !subjectId) return [...rows];
  return rows.map((message) => {
    if (message.role !== 'user' || !message.content.includes('<reference ')) return message;
    const command = message.originCommandId;
    const session = message.originMessage?.sessionId ?? message.sessionId;
    const span =
      command &&
      caller.privateData?.referenceSpan?.(storeId, subjectId, session, command, message.content);
    if (!span || !command) return message;
    const referenceFileIds = message.files?.flatMap(({ name, reference }) =>
      reference && reference.id === `input-file-${previewUploadId(command, reference.hash, name)}`
        ? [reference.id]
        : [],
    );
    return {
      ...message,
      referenceSpan: span,
      ...(referenceFileIds?.length ? { referenceFileIds } : {}),
    };
  });
}

export async function invokeMessages(
  this: NativeCaller,
  request: Exclude<NativeRequest, { method: 'attach' }>,
  context: RequestContext,
): Promise<NativeResult> {
  const { generation } = context;
  let result: NativeResult;
  switch (request.method) {
    case 'messages.close':
      if (this.previewRead?.readId === request.readId) {
        this.previewRead.abort.abort();
        this.previewRead = undefined;
      }
      if (this.messageRead?.readId === request.readId) {
        this.messageRead.abort.abort();
        this.messageRead = undefined;
      }
      result = null;
      break;
    case 'execution.result': {
      const snapshot = this.controller.snapshot;
      const verify = () => {
        this.assertGeneration(request.generation);
        const current = this.controller.snapshot;
        const message = request.planMessageId
          ? this.observedMessages.get(request.planMessageId)
          : undefined;
        const observed = request.planMessageId
          ? message?.role === 'tool' &&
            message.status === 'complete' &&
            !message.originMessage &&
            message.contentFormat !== 'unsupported' &&
            message.sessionId === snapshot?.sessionId &&
            !!message.runId &&
            message.sourceIds?.length === 1 &&
            message.sourceIds[0] === request.executionId
          : current?.view.executions.some(
              (execution) =>
                execution.id === request.executionId &&
                execution.resultRevision === request.resultRevision,
            );
        if (
          !snapshot ||
          !current ||
          current.view.storeId !== snapshot.view.storeId ||
          this.selected !== snapshot.sessionId ||
          current.sessionId !== snapshot.sessionId ||
          this.observationUnavailable ||
          this.permissionUnavailable ||
          this.selection !== request.viewSelection ||
          this.historyEpoch !== request.historyEpoch ||
          !observed
        )
          throw new ClientError('native_selection_changed');
        return message;
      };
      const message = verify();
      const execution = await this.client.getExecution(request.executionId, {
        signal: AbortSignal.timeout(8_000),
      });
      verify();
      if (
        execution.id !== request.executionId ||
        execution.sessionId !== snapshot!.sessionId ||
        execution.resultRevision !== request.resultRevision
      )
        throw new ClientError('native_selection_changed');
      if (request.planMessageId) {
        const input = execution.toolInput;
        if (
          execution.originStoreId !== snapshot!.view.storeId ||
          execution.runId !== message?.runId ||
          !nativePlanWriteFile(execution) ||
          !input ||
          typeof input !== 'object' ||
          Array.isArray(input) ||
          typeof input.body !== 'string'
        )
          throw new ClientError('native_selection_changed');
        result = { kind: 'execution.result', result: null, planBody: input.body };
      } else result = { kind: 'execution.result', result: execution.result };
      break;
    }
    case 'messages.text': {
      const snapshot = this.controller.snapshot;
      const message = this.observedMessages.get(request.messageId);
      const body = message?.deferredText;
      const verify = () => {
        this.assertGeneration(request.generation);
        if (
          !snapshot ||
          !message ||
          !body ||
          this.observationUnavailable ||
          this.permissionUnavailable ||
          this.selected !== message.sessionId ||
          snapshot.sessionId !== message.sessionId ||
          this.selection !== request.viewSelection ||
          this.historyEpoch !== request.historyEpoch ||
          this.observedMessages.get(request.messageId)?.deferredText?.sha256 !== body.sha256
        )
          throw new ClientError('message_text_unavailable');
      };
      verify();
      const chunk = await this.client.readMessageText(
        message!.sessionId,
        message!.id,
        {
          storeId: snapshot!.view.storeId,
          seq: message!.seq,
          sha256: body!.sha256,
          offset: request.offset,
        },
        { signal: AbortSignal.timeout(8_000) },
      );
      verify();
      if (
        chunk.storeId !== snapshot!.view.storeId ||
        chunk.sessionId !== message!.sessionId ||
        chunk.messageId !== message!.id ||
        chunk.seq !== message!.seq ||
        chunk.sha256 !== body!.sha256 ||
        chunk.bytes !== body!.bytes ||
        chunk.offset !== request.offset
      )
        throw new ClientError('message_text_identity_mismatch');
      result = { kind: 'messages.text', ...chunk };
      break;
    }
    case 'messages': {
      const snapshot =
        this.controller.snapshot?.sessionId === request.sessionId
          ? this.controller.snapshot
          : this.lastView?.selection === this.selection &&
              this.lastView.snapshot.sessionId === request.sessionId
            ? this.lastView.snapshot
            : request.window
              ? this.openingSnapshot()
              : undefined;
      if (!snapshot || this.selected !== request.sessionId)
        throw new ClientError('native_selection_changed');
      if (request.expectedStoreId && request.expectedStoreId !== snapshot.view.storeId)
        throw new ClientError('store_identity_mismatch');
      const upperSeq = request.upperSeq ?? snapshot.view.session.nextSeq,
        selection = this.selection,
        historyEpoch = this.historyEpoch;
      if (!request.changes && BigInt(upperSeq) > BigInt(snapshot.view.session.nextSeq))
        throw new ClientError('history_high_water_unavailable');
      const historyCursor =
        this.historyHead?.sessionId === this.selected &&
        this.historyHead.selection === selection &&
        BigInt(this.historyHead.cursor) > BigInt(snapshot.view.snapshotCursor)
          ? this.historyHead.cursor
          : snapshot.view.snapshotCursor;
      if (request.changes && BigInt(request.changes.upperCursor) > BigInt(historyCursor))
        throw new ClientError('history_high_water_unavailable');
      const readId = request.readId ?? crypto.randomUUID();
      // Preview changes are speculative and must not cancel or checkpoint the baseline.
      const lane = request.previews && request.changes ? 'previewRead' : 'messageRead';
      if (
        this[lane]?.readId !== readId ||
        this[lane].generation !== request.generation ||
        this[lane].selection !== selection ||
        this[lane].sessionId !== request.sessionId ||
        this[lane].storeId !== snapshot.view.storeId ||
        this[lane].upperSeq !== upperSeq ||
        this[lane].abort.signal.aborted
      ) {
        this[lane]?.abort.abort();
        this[lane] = {
          readId,
          generation: request.generation,
          selection,
          sessionId: request.sessionId,
          storeId: snapshot.view.storeId,
          upperSeq,
          abort: new AbortController(),
        };
      }
      const reading = this[lane]!;
      if (request.window) {
        if (!this.client.serverInfo?.capabilities.includes('conversation_window'))
          throw new ClientError('capability_unavailable');
        const prepared = this.recentHistory;
        const prefetched = prepared?.prepared;
        const session = snapshot.view.session;
        const signal = reading.abort.signal;
        const fromSelection =
          !request.beforeSeq &&
          request.limit === recentConversationWindowRows &&
          prefetched?.window &&
          prepared?.selection === selection &&
          prepared.epoch === historyEpoch &&
          prefetched.storeId === snapshot.view.storeId &&
          prefetched.sessionId === session.id &&
          prefetched.contextSelectionId === session.contextSelectionId &&
          prefetched.upperSeq === upperSeq
            ? await prefetched.window
            : undefined;
        signal.throwIfAborted();
        const window =
          fromSelection &&
          BigInt(fromSelection.snapshotCursor) >= BigInt(snapshot.view.snapshotCursor)
            ? fromSelection
            : await this.client.readConversationWindow(
                session.id,
                {
                  storeId: snapshot.view.storeId,
                  contextSelectionId: session.contextSelectionId,
                  upperSeq,
                  ...(request.beforeSeq ? { beforeSeq: request.beforeSeq } : {}),
                  ...(!request.beforeSeq && request.limit === recentConversationWindowRows
                    ? nativeConversationOpening(this.client)
                    : request.limit
                      ? { limit: request.limit }
                      : {}),
                },
                { signal },
              );
        signal.throwIfAborted();
        if (
          this[lane] !== reading ||
          this.selected !== session.id ||
          this.selection !== selection ||
          this.historyEpoch !== historyEpoch
        )
          throw new ClientError('native_selection_changed');
        verifyNativeConversationWindow(
          window,
          session,
          snapshot.view.storeId,
          snapshot.view.snapshotCursor,
        );
        if (prepared && prepared === this.recentHistory) this.closeRecentHistory();
        const presentation = nativeConversationWindow(window);
        const rows = window.messages.map((message) => structuredClone(message));
        for (const message of rows) this.observedMessages.set(message.id, message);
        for (const input of window.openingInputs ?? []) this.observedMessages.set(input.id, input);
        observeRetryHistory(this);
        if (request.beforeSeq === undefined)
          reading.window = {
            cursor: snapshot.view.snapshotCursor,
            beforeSeq: window.nextBeforeSeq,
            rows: [rows],
          };
        else if (reading.window?.beforeSeq === request.beforeSeq) {
          reading.window.rows.push(rows);
          reading.window.beforeSeq = window.nextBeforeSeq;
        } else reading.window = undefined;
        if (reading.window?.beforeSeq === null) {
          const all = reading.window.rows.reverse().flat();
          this.observedMessages = new Map(all.map((row) => [row.id, row]));
          if (!this.permissionUnavailable && !this.observationUnavailable) {
            const key = JSON.stringify([
              this.generation,
              snapshot.view.storeId,
              session.workspaceId,
              session.id,
              historyEpoch,
              true,
            ]);
            this.historyResume.complete(key, reading.window.cursor, upperSeq, all);
          }
          this.startModelRetryHistoryAfterPage(snapshot.view);
          reading.window = undefined;
        }
        result = {
          messages: withReferenceSpans(this, window.messages),
          highWaterSeq: upperSeq,
          nextAfterSeq: null,
          window: {
            snapshotCursor: window.snapshotCursor,
            nextBeforeSeq: window.nextBeforeSeq,
            openingInputs: window.openingInputs,
            ...presentation,
            openingOutputs:
              this.permissionUnavailable || this.observationUnavailable
                ? undefined
                : this.outputDisplayVersions.opening(session.id, window),
          },
        };
        break;
      }
      const previews = request.changes
        ? this.client.serverInfo?.capabilities.includes('session_state') === true
        : !!request.previews;
      const historyKey = JSON.stringify([
        this.generation,
        snapshot.view.storeId,
        snapshot.view.session.workspaceId,
        request.sessionId,
        historyEpoch,
        previews,
      ]);
      const baselineEligible =
        !request.changes &&
        this.client.serverInfo?.capabilities.includes('message_changes') &&
        upperSeq === snapshot.view.session.nextSeq &&
        !this.permissionUnavailable &&
        !this.observationUnavailable &&
        snapshot === this.controller.snapshot &&
        snapshot.view.session.deletedAt == null;
      if (
        baselineEligible &&
        request.resume &&
        request.afterSeq === '0' &&
        request.resume.upperCursor === snapshot.view.snapshotCursor
      ) {
        this.historyResume.hold(this.observedMessages);
        const restored = await this.historyResume
          .read(
            this.client,
            historyKey,
            request.sessionId,
            snapshot.view.storeId,
            upperSeq,
            request.resume,
            !!request.previews,
            reading.abort.signal,
          )
          .catch((error) => {
            if (['cursor_expired', 'response_too_large'].includes((error as ClientError).code))
              return;
            throw error;
          });
        reading.abort.signal.throwIfAborted();
        if (
          this[lane] !== reading ||
          selection !== this.selection ||
          historyEpoch !== this.historyEpoch ||
          this.selected !== request.sessionId
        )
          throw new ClientError('native_selection_changed');
        if (
          restored &&
          snapshot === this.controller.snapshot &&
          !this.permissionUnavailable &&
          !this.observationUnavailable &&
          Buffer.byteLength(JSON.stringify(restored.page)) <= 4 * 1048576 - 256
        ) {
          this.observedMessages = restored.rows;
          observeRetryHistory(this);
          this.historyResume.complete(
            historyKey,
            request.resume.upperCursor,
            upperSeq,
            restored.advanced ? [...restored.rows.values()] : undefined,
          );
          this.startModelRetryHistoryAfterPage(snapshot.view);
          result = { ...restored.page, messages: withReferenceSpans(this, restored.page.messages) };
          break;
        }
      }
      if (baselineEligible && (request.afterSeq ?? '0') === '0')
        reading.baseline = {
          key: historyKey,
          cursor: snapshot.view.snapshotCursor,
          upperSeq,
          afterSeq: '0',
          rows: [],
          bytes: 0,
        };
      else if (
        !baselineEligible ||
        reading.baseline?.key !== historyKey ||
        reading.baseline.afterSeq !== request.afterSeq
      )
        reading.baseline = undefined;
      let limit = Math.min(request.limit ?? 100, reading.effectiveLimit ?? Infinity);
      for (;;) {
        let messages: Message[];
        let changesPage: Awaited<ReturnType<AgentClient['listMessageChanges']>> | undefined;
        try {
          if (request.changes) {
            changesPage = await this.client.listMessageChanges(
              request.sessionId,
              {
                storeId: snapshot.view.storeId,
                ...request.changes,
                ...(this.client.serverInfo?.capabilities.includes('session_state')
                  ? { previews: 'true' as const }
                  : {}),
                upperSeq: request.upperSeq,
                afterSeq: request.afterSeq,
                limit,
              },
              { signal: reading.abort.signal },
            );
            messages = changesPage.messages;
          } else {
            const prefetched = this.recentHistory;
            const page = prefetched?.prepared;
            const reusable =
              page &&
              request.previews &&
              limit === 200 &&
              prefetched?.selection === selection &&
              prefetched.epoch === historyEpoch &&
              page.storeId === snapshot.view.storeId &&
              page.sessionId === request.sessionId &&
              page.cursor === snapshot.view.snapshotCursor &&
              page.contextSelectionId === snapshot.view.session.contextSelectionId &&
              page.upperSeq === upperSeq &&
              page.afterSeq === request.afterSeq;
            const ready = reusable ? await page.messages : undefined;
            reading.abort.signal.throwIfAborted();
            if (prefetched === this.recentHistory) this.closeRecentHistory();
            messages =
              ready ??
              (await this.client.listMessages(request.sessionId, {
                afterSeq: request.afterSeq,
                upperSeq,
                limit,
                ...(request.previews ? { previews: true } : {}),
                signal: reading.abort.signal,
              }));
          }
        } catch (error) {
          if (
            lane === 'messageRead' &&
            request.changes &&
            (error as { code?: string }).code === 'cursor_expired' &&
            !reading.abort.signal.aborted &&
            this[lane] === reading &&
            historyEpoch === this.historyEpoch &&
            selection === this.selection &&
            request.sessionId === this.selected
          ) {
            this.historyEpoch++;
            this.historyResume.clear();
            this.closeRecentHistory();
            this.historyHead = undefined;
            this.permissionUnavailable = true;
            if (this.observer) this.scheduleSelectionRefresh(this.observer.signal);
            this.changed();
            throw new ClientError('native_selection_changed');
          }
          if ((error as { code?: string }).code !== 'response_too_large' || limit === 1)
            throw error;
          limit = Math.max(1, Math.floor(limit / 2));
          continue;
        }
        reading.abort.signal.throwIfAborted();
        if (
          selection !== this.selection ||
          historyEpoch !== this.historyEpoch ||
          request.sessionId !== this.selected ||
          this[lane] !== reading
        )
          throw new ClientError('native_selection_changed');
        const page = {
          messages: withReferenceSpans(this, messages),
          highWaterSeq: changesPage?.highWaterSeq ?? upperSeq,
          nextAfterSeq: changesPage
            ? changesPage.nextAfterSeq
            : messages.length === limit && messages.at(-1)!.seq !== upperSeq
              ? messages.at(-1)!.seq
              : null,
          ...(changesPage
            ? {
                changes: {
                  afterCursor: changesPage.afterCursor,
                  upperCursor: changesPage.upperCursor,
                  nextCursor: changesPage.nextCursor,
                  removedIds: changesPage.removedIds,
                },
              }
            : {}),
        };
        if (Buffer.byteLength(JSON.stringify(page)) > 4 * 1048576 - 256) {
          if (limit === 1) throw new ClientError('history_item_unavailable');
          limit = Math.max(1, Math.floor(limit / 2));
          continue;
        }
        if (changesPage) reading.upperSeq = changesPage.highWaterSeq;
        reading.effectiveLimit = Math.min(reading.effectiveLimit ?? Infinity, limit);
        if (lane === 'previewRead') {
          result = page;
          break;
        }
        this.historyResume.advance(historyKey, changesPage, request.afterSeq);
        const observed = messages.map((message) => structuredClone(message));
        for (const message of observed) this.observedMessages.set(message.id, message);
        for (const id of changesPage?.removedIds ?? []) this.observedMessages.delete(id);
        observeRetryHistory(this);
        if (reading.baseline) {
          if (!this.historyResume.append(reading.baseline, observed)) reading.baseline = undefined;
          else if (page.nextAfterSeq === null) {
            const { key, cursor, upperSeq, rows } = reading.baseline;
            this.historyResume.complete(key, cursor, upperSeq, rows);
            this.observedMessages = new Map(reading.baseline.rows.map((row) => [row.id, row]));
            reading.baseline = undefined;
          } else reading.baseline.afterSeq = page.nextAfterSeq;
        }
        if (
          page.nextAfterSeq === null &&
          (changesPage || request.afterSeq !== recentHistoryAfterSeq(upperSeq))
        )
          this.startModelRetryHistoryAfterPage(snapshot.view);
        result = page;
        break;
      }
      break;
    }
    case 'caller.list':
      result = {
        kind: 'caller.directory',
        records: this.requireCaller()
          .records()
          .map((row) => this.callerMetadata(row)),
      };
      break;
    case 'caller.prepare': {
      if (request.intent.kind === 'execution.cancel') {
        const { intent, sessionId } = request;
        const snapshot = this.writableScope(sessionId);
        const card = snapshot.interactions.find(
          (candidate) =>
            candidate.executionId === intent.executionId &&
            candidate.presentationSessionId === sessionId &&
            candidate.originStoreId === intent.expectedStoreId &&
            candidate.state === 'pending' &&
            isOrdinaryNativeApproval(candidate),
        );
        // The card may have closed or changed while the IPC was in flight.
        // Never reinterpret its stop as a generic cancellation of a live Job.
        if (
          request.approval &&
          (card?.id !== request.approval.interactionId ||
            card.revision !== request.approval.revision)
        )
          throw new ClientError('interaction_observation_changed');
        if (card) {
          const selection = this.selection;
          const verify = () => {
            this.assertGeneration(request.generation);
            if (
              this.selected !== sessionId ||
              this.selection !== selection ||
              this.client.serverInfo?.storeId !== intent.expectedStoreId
            )
              throw new ClientError('native_selection_changed');
          };
          const row = await this.requireCaller().prepareApprovalStop(
            card,
            intent.commandId,
            verify,
          );
          result = this.callerMetadata(row);
          break;
        }
      }
      if (request.intent.kind === 'command.cancel' && !this.controller.snapshot) {
        // A routine refresh drops the writable snapshot temporarily. The retained
        // selection only identifies the candidate. Verify its live Run before saving.
        const { intent, sessionId } = request;
        const selection = this.selection,
          epoch = this.historyEpoch;
        const retained = this.lastView;
        const check = async () => {
          this.assertGeneration(request.generation);
          if (
            this.closed ||
            this.selected !== sessionId ||
            this.selection !== selection ||
            this.historyEpoch !== epoch ||
            this.observationUnavailable ||
            this.permissionUnavailable
          )
            throw new ClientError('native_selection_changed');
        };
        await check();
        const run = retained?.snapshot.view.runs.find(
          (r) => r.isActive && r.originCommandId === intent.targetCommandId,
        );
        if (
          !retained ||
          retained.selection !== selection ||
          retained.historyEpoch !== epoch ||
          retained.snapshot.sessionId !== sessionId ||
          !run ||
          run.sessionId !== sessionId ||
          run.originStoreId !== intent.expectedStoreId
        )
          throw new ClientError('native_run_unavailable');
        const live = await this.client.getRun(run.id);
        if (
          !live.isActive ||
          live.id !== run.id ||
          live.originStoreId !== intent.expectedStoreId ||
          live.sessionId !== sessionId ||
          live.originCommandId !== intent.targetCommandId
        )
          throw new ClientError('native_run_unavailable');
        const view = await this.client.getSessionState(sessionId);
        if (view.session.contextSelectionId !== retained.snapshot.view.session.contextSelectionId)
          throw new ClientError('native_selection_changed');
        const row = await this.requireCaller().prepare(sessionId, intent, undefined, check, view);
        result = this.callerMetadata(row);
        break;
      }
      if (commandsWithoutWorkspace.has(request.intent.kind)) this.writableScope(request.sessionId);
      else this.availableWorkspaceScope(request.sessionId);
      const row = await this.requireCaller().prepare(
        request.sessionId,
        request.intent,
        request.draft,
      );
      if (
        (request.intent.kind === 'run.start' || request.intent.kind === 'input.follow_up') &&
        request.intent.modelId
      )
        this.requirePrivateData().rememberModelRoute(
          request.intent.expectedStoreId,
          request.sessionId,
          request.intent.modelId,
        );
      result = this.callerMetadata(row);
      break;
    }
    case 'caller.submit':
    case 'caller.lookup': {
      const stored = this.requireCaller().record(request.commandId);
      if (
        request.method === 'caller.submit' &&
        stored &&
        !commandsWithoutWorkspace.has(stored.intent.request.kind) &&
        this.controller.snapshot?.workspaceUnavailable &&
        this.controller.snapshot.sessionId === stored.intent.scope.sessionId
      )
        throw new ClientError('workspace_identity_unavailable');
      let verified = true;
      try {
        const original = this.requireCaller().record(request.commandId);
        if (
          request.method === 'caller.submit' &&
          original?.intent.request.kind !== 'extension.invoke'
        )
          await this.requireCaller().submit(request.commandId);
        else await this.requireCaller().lookup(request.commandId);
      } catch {
        verified = false;
      }
      const row = this.requireCaller().record(request.commandId);
      if (!row) throw new ClientError('caller_intent_missing');
      // A stop rejected before the client call has no server receipt to find.
      // Never infer this from a missing GET for a submitted or unknown request.
      const settledStop =
        row.intent.request.kind === 'execution.cancel' &&
        (row.phase === 'rejected' || row.phase === 'applied') &&
        row.intent.scope.storeId === this.client.serverInfo?.storeId &&
        row.intent.subjectId === this.client.serverInfo.subjectId;
      result = {
        ...this.callerMetadata(row),
        ...(!verified && !settledStop ? { phase: 'unknown' as const } : {}),
      };
      break;
    }
    case 'caller.clear':
      await this.requireCaller().clear(request.commandId);
      result = null;
      break;
    case 'caller.body': {
      const row = this.requireCaller().record(request.commandId);
      if (!row) throw new ClientError('caller_intent_missing');
      let read = this.callerReads.get(request.readId);
      if (!read) {
        if (request.offset !== 0 || this.callerReads.size >= 16)
          throw new ClientError('caller_reader_unavailable');
        const body = callerCanonical(row.intent.request);
        read = {
          commandId: request.commandId,
          body,
          hash: callerTextDigest(body),
          nextOffset: 0,
        };
        this.callerReads.set(request.readId, read);
      }
      if (
        read.commandId !== request.commandId ||
        read.hash !== row.intent.bodyDigest ||
        request.offset !== read.nextOffset
      )
        throw new ClientError('caller_reader_unavailable');
      let end = Math.min(read.body.length, request.offset + request.limit);
      if (
        end < read.body.length &&
        end > request.offset &&
        /[\uD800-\uDBFF]/.test(read.body[end - 1]!)
      )
        end--;
      if (end === request.offset && end < read.body.length)
        throw new ClientError('caller_reader_unavailable');
      read.nextOffset = end;
      result = {
        kind: 'caller.body',
        commandId: read.commandId,
        readId: request.readId,
        bodyDigest: read.hash,
        offset: request.offset,
        nextOffset: end,
        eof: end === read.body.length,
        data: read.body.slice(request.offset, end),
        bodyBytes: Buffer.byteLength(read.body),
      };
      break;
    }
    case 'caller.close':
      this.callerReads.delete(request.readId);
      result = null;
      break;
    default:
      return invokeSubmission.call(this, request, context);
  }
  this.assertGeneration(generation);
  return result;
}
