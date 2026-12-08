import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  type AgentClient,
  ClientError,
  type Command,
  type InputFileReference,
  type InputImage,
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
      const read = async (reference: NonNullable<InputFileReference['reference']>) => {
        const value = await this.client.readArtifact(
          reference.sessionId,
          { ...current, refId: reference.id, scope: reference.scope },
          { expectedReference: reference, signal: deadline(15000) },
        );
        verify();
        return value.content;
      };
      const importId = (referenceId: string, index: number) =>
        createHash('sha256')
          .update(JSON.stringify([commandId, referenceId, index]))
          .digest('hex');
      const publishedImages: InputImage[] = [];
      for (const [index, { name, reference }] of images.entries()) {
        const bytes = await read(reference);
        publishedImages.push(
          await this.client.uploadInputImage(
            sessionId,
            {
              ...current,
              id: importId(reference.id, index),
              name,
              mediaType: reference.mediaType,
              data: Buffer.from(bytes).toString('base64'),
            },
            { signal: deadline(15000) },
          ),
        );
      }
      const publishedFiles: InputFileReference[] = [];
      for (const [index, file] of files.entries()) {
        const { reference, name } = file;
        if (!reference) {
          publishedFiles.push({ name, uri: file.uri });
          continue;
        }
        const bytes = await read(reference);
        publishedFiles.push(
          await this.client.uploadInputFile(
            sessionId,
            {
              ...current,
              id: importId(reference.id, index),
              name,
              mediaType: reference.mediaType,
              size: reference.size,
              hash: reference.hash,
            },
            bytes,
            { signal: deadline(15000) },
          ),
        );
      }
      verify();
      const imports = publishedFiles.filter((file) => !!file.reference);
      if (imports.length)
        await this.client.prepareWorkingInputs(
          {
            ...current,
            targetSessionId: sessionId,
            commandId,
            files: imports,
          },
          { signal: deadline(15000) },
        );
      verify();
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
      await journal.prepareMessageEdit(sessionId, intent, verify, deadline(10000));
      try {
        verify();
      } catch (error) {
        journal.rejectUndispatched(commandId, verify);
        throw error;
      }
      dispatched = true;
      const receipt = await journal.submit(commandId, verify, AbortSignal.timeout(12000));
      return await this.outcome(journal, request, receipt, signal);
    } catch (error) {
      return dispatched
        ? this.unconfirmed(journal, request, error)
        : result(request, 'failed', code(error));
    }
  }
}
