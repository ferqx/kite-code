import { setTimeout as delay } from 'node:timers/promises';
import { messageEditAttachments } from '@kite-ai/agent/artifacts';
import {
  type AgentClient,
  ClientError,
  type Command,
  type Message,
  type SessionView,
} from '@kite-ai/client';
import type {
  MessageEditCancelRequest,
  MessageEditRequest,
  MessageEditResult,
} from '../src/message-edit';
import type { NativeCallerCommandRequest } from '../src/native-bridge';
import { promptTextForSend } from '../src/prompt-text';
import type { NativeCallerJournal } from './caller-journal';

type EditTarget = Pick<MessageEditRequest, 'sessionId' | 'messageId' | 'commandId'>;
type Attempt = {
  target: EditTarget;
  storeId: string;
  abort: AbortController;
  pending: Promise<MessageEditResult>;
};

function code(error: unknown) {
  const value = error instanceof ClientError ? error.code : (error as Error | undefined)?.message;
  return value && /^[a-z][a-z0-9_]{0,80}$/u.test(value) ? value : 'message_edit_failed';
}

function result(
  target: EditTarget,
  phase: MessageEditResult['phase'],
  error?: string,
): MessageEditResult {
  return {
    kind: 'messageEdit.result',
    phase,
    ...(phase === 'applied'
      ? { sessionId: target.sessionId, inputCommandId: target.commandId }
      : {}),
    ...(error ? { error } : {}),
  };
}

export class NativeMessageEdit {
  private readonly attempts = new Map<string, Attempt>();
  private readonly client: AgentClient;
  private readonly journal: () => NativeCallerJournal;
  constructor(client: AgentClient, journal: () => NativeCallerJournal) {
    this.client = client;
    this.journal = journal;
  }

  send(request: MessageEditRequest, message: Message, source: SessionView, verify: () => void) {
    const journal = this.journal();
    const pending = this.pending(request);
    if (pending) return pending.pending;
    if (journal.record(request.commandId)) return this.lookup(request);
    const abort = new AbortController();
    const work = this.perform(
      journal,
      request,
      message,
      source,
      () => {
        abort.signal.throwIfAborted();
        verify();
      },
      abort.signal,
    ).finally(() => this.attempts.delete(request.commandId));
    this.attempts.set(request.commandId, {
      target: request,
      storeId: source.storeId,
      abort,
      pending: work,
    });
    return work;
  }

  private pending(target: EditTarget) {
    const attempt = this.attempts.get(target.commandId);
    if (
      attempt &&
      (attempt.storeId !== this.client.serverInfo?.storeId ||
        attempt.target.sessionId !== target.sessionId ||
        attempt.target.messageId !== target.messageId)
    )
      throw new ClientError('message_edit_source_changed');
    return attempt;
  }

  cancel(request: MessageEditCancelRequest) {
    this.pending(request)?.abort.abort(new ClientError('message_edit_cancelled'));
  }

  async lookup(request: EditTarget): Promise<MessageEditResult> {
    const pending = this.pending(request);
    if (pending) return pending.pending;
    const journal = this.journal();
    const row = journal.record(request.commandId);
    if (!row) return result(request, 'ready');
    const { scope, request: intent } = row.intent;
    if (
      scope.sessionId !== request.sessionId ||
      scope.storeId !== this.client.serverInfo?.storeId ||
      intent.kind !== 'run.start' ||
      intent.edit?.messageId !== request.messageId
    )
      throw new ClientError('message_edit_source_changed');
    try {
      return await this.outcome(
        journal,
        request,
        await journal.lookup(request.commandId, AbortSignal.timeout(10000)),
      );
    } catch (error) {
      return this.unconfirmed(journal, request, error);
    }
  }

  private async outcome(
    journal: NativeCallerJournal,
    target: EditTarget,
    receipt: Command,
    signal?: AbortSignal,
  ) {
    const deadline = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
      : AbortSignal.timeout(10000);
    while (receipt.status === 'accepted') {
      await delay(250, undefined, { signal: deadline });
      receipt = await journal.lookup(target.commandId, deadline);
    }
    if (receipt.status === 'applied') return result(target, 'applied');
    if (receipt.status === 'rejected') {
      const reason = receipt.receipt;
      return result(
        target,
        'failed',
        reason &&
          typeof reason === 'object' &&
          !Array.isArray(reason) &&
          typeof reason.reason === 'string'
          ? reason.reason
          : 'message_edit_input_rejected',
      );
    }
    return result(target, 'unknown', 'message_edit_input_unknown');
  }

  private unconfirmed(journal: NativeCallerJournal, target: EditTarget, error: unknown) {
    return result(
      target,
      journal.record(target.commandId)?.phase === 'rejected' ? 'failed' : 'unknown',
      code(error),
    );
  }

  private async perform(
    journal: NativeCallerJournal,
    request: MessageEditRequest,
    message: Message,
    source: SessionView,
    verify: () => void,
    signal: AbortSignal,
  ): Promise<MessageEditResult> {
    const content = promptTextForSend(request.content);
    const images = message.images ?? [];
    const files = message.files ?? [];
    const { modelId, reasoningEffort } = request;
    if (!content.trim() && !images.length && !files.length)
      return result(request, 'failed', 'empty_input');
    const { commandId } = request;
    const deadline = (ms: number) => AbortSignal.any([signal, AbortSignal.timeout(ms)]);
    let dispatched = false;
    try {
      verify();
      const sessionId = source.session.id;
      const current = { expectedStoreId: source.storeId };
      const { images: publishedImages, files: publishedFiles } = messageEditAttachments(
        commandId,
        sessionId,
        images,
        files,
      );
      const intent: Extract<NativeCallerCommandRequest, { kind: 'run.start' }> = {
        kind: 'run.start',
        ...current,
        commandId,
        edit: {
          messageId: message.id,
          seq: message.seq,
          expectedContextSelectionId: source.session.contextSelectionId,
          expectedHighWaterSeq: source.session.nextSeq,
        },
        content,
        modelId,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        ...(publishedImages.length ? { images: publishedImages } : {}),
        ...(publishedFiles.length ? { files: publishedFiles } : {}),
      };
      const original = (message as Message & { referenceSpan?: readonly [number, number] })
        .referenceSpan;
      let span: readonly [number, number] | undefined;
      if (original) {
        const block = message.content.slice(original[0], original[1]);
        if (!block || !content.endsWith(block)) throw Error('message_edit_source_changed');
        span = [content.length - block.length, content.length];
      }
      await journal.prepareMessageEdit(sessionId, intent, verify, deadline(10000), span);
      try {
        verify();
      } catch (error) {
        journal.rejectUndispatched(commandId, verify);
        throw error;
      }
      dispatched = true;
      // The Service can prepare managed copies inside this request. The UI's
      // shorter observation window is not a cancellation of that submission.
      const receipt = await journal.submit(
        commandId,
        verify,
        deadline(publishedFiles.some((file) => file.reference) ? 120000 : 12000),
      );
      return await this.outcome(journal, request, receipt, signal);
    } catch (error) {
      return dispatched
        ? this.unconfirmed(journal, request, error)
        : result(request, 'failed', code(error));
    }
  }
}
