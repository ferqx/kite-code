import type { Message } from '@kite-ai/client';
import { fitsPromptBudget, inputEnvelopeBytes } from '@kite-ai/trajectory';
import {
  Button,
  exceedsMessageTokens,
  MessageLimitDialog,
  type MessageLimitReason,
  Spinner,
  Textarea,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useCallback, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { messageSpan } from './message-edit';
import { readNativeBodyChunks } from './native-body-chunks';
import type { NativeBridge } from './native-bridge';
import type { NativeModelChoice } from './native-model-picker';
import { nativeReadDeadline } from './native-read-deadline';
import { readReferenceHistory } from './reference-history';

type Scope = {
  generation: number;
  sessionId: string;
  storeId: string;
  viewSelection: number;
  historyEpoch: number;
  contextSelectionId: string;
};
type Draft = {
  messageId: string;
  message: Message;
  sessionId: string;
  storeId: string;
  contextSelectionId?: string;
  editorId: string;
  commandId: string;
  text: string;
  hasAttachments: boolean;
  references?: string;
  loading?: boolean;
  sending?: boolean;
  unknown?: boolean;
};

async function originalText(
  bridge: NativeBridge,
  scope: Scope,
  message: Message,
  check: () => void,
) {
  if (!message.deferredText) return message.content;
  const { sha256, bytes } = message.deferredText;
  const invalid = () => Error('message_text_unavailable');
  const byteLength = Number(bytes);
  if (!Number.isSafeInteger(byteLength) || byteLength > inputEnvelopeBytes || byteLength <= 0)
    throw invalid();
  const body = await readNativeBodyChunks({
    byteLength,
    readId: message.id,
    kind: 'messages.text',
    check,
    invalid,
    read: async (offset) => {
      const chunk = await bridge.request({
        method: 'messages.text',
        generation: scope.generation,
        viewSelection: scope.viewSelection,
        historyEpoch: scope.historyEpoch,
        messageId: message.id,
        offset: String(offset),
      });
      if (
        !chunk ||
        !('kind' in chunk) ||
        chunk.kind !== 'messages.text' ||
        !('sha256' in chunk) ||
        chunk.bytes !== bytes ||
        chunk.sha256 !== sha256 ||
        chunk.messageId !== message.id ||
        chunk.sessionId !== scope.sessionId ||
        chunk.storeId !== scope.storeId ||
        chunk.seq !== message.seq
      )
        throw invalid();
      return {
        ...chunk,
        readId: chunk.messageId,
        offset: Number(chunk.offset),
        nextOffset: Number(chunk.nextOffset),
        eof: chunk.nextOffset === bytes,
      };
    },
  });
  const digest = await crypto.subtle.digest('SHA-256', body);
  if (
    Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('') !==
    sha256
  )
    throw invalid();
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
}

function editError(code?: string) {
  if (code === 'message_edit_attachment_unavailable')
    return displayText('activity', 'originalAttachmentUnavailableNotResent');
  if (code?.includes('artifact') || code?.includes('attachment'))
    return displayText('activity', 'attachmentUnreadableEditsRetainedRetry');
  if (code === 'context_execution_unsettled' || code === 'session_busy')
    return displayText('activity', 'waitForTasksAndMessagesInThe');
  if (code === 'workspace_identity_unavailable')
    return displayText('activity', 'workspaceUnavailableCheckBeforeResending');
  if (code === 'model_unavailable')
    return displayText('activity', 'selectedModelUnavailableChooseAnotherAndResend');
  if (code === 'context_boundary_unpaired')
    return displayText('activity', 'earlierToolHistoryIncompleteResendAnotherMessage');
  if (code === 'native_selection_changed' || code === 'context_selection_changed')
    return displayText('activity', 'chatChangedEditsRetainedRetry');
  if (code === 'message_edit_cancelled')
    return displayText('activity', 'sendingStoppedEditsRetained');
  if (code === 'message_edit_source_changed' || code === 'context_boundary_invalid')
    return displayText('activity', 'messagePositionChangedReopenEditor');
  return displayText('activity', 'notResentDraftRetained');
}

type AcceptedEdit = Pick<
  Draft,
  'storeId' | 'sessionId' | 'message' | 'text' | 'contextSelectionId'
> & {
  inputCommandId: string;
};

const editOutcomeUnknown = () =>
  displayText('activity', 'resendUnconfirmedSelectCheckResendResult');

export function useNativeMessageEditor(
  bridge: NativeBridge,
  scope: Scope | undefined,
  report: (message?: string) => void,
  dismiss: (message: string) => void,
) {
  const uiText = useTranslation('activity');

  const key = scope && JSON.stringify([scope.storeId, scope.sessionId]);
  const [limit, setLimit] = useState<{ id: string; reason: MessageLimitReason }>();
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const [accepted, setAccepted] = useState(new Map<string, AcceptedEdit>());
  const draft = key ? drafts.get(key) : undefined;
  const acceptedTarget = key ? accepted.get(key) : undefined;
  const opening = useRef(new Map<string, string>());
  const focusedDraft = useRef<string | undefined>(undefined);
  const sending = useRef(new Map<string, symbol>());
  const triggers = useRef(new Map<string, HTMLElement>());
  function setDraft(change: Draft | undefined | ((value: Draft | undefined) => Draft | undefined)) {
    if (!key) return;
    setDrafts((previous) => {
      const next = new Map(previous);
      const value = typeof change === 'function' ? change(previous.get(key)) : change;
      if (value === previous.get(key)) return previous;
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  }
  const acknowledge = useCallback(
    (commandId: string) => {
      if (!key) return;
      setAccepted((previous) => {
        if (previous.get(key)?.inputCommandId !== commandId) return previous;
        const next = new Map(previous);
        next.delete(key);
        return next;
      });
    },
    [key],
  );
  function open(message: Message, scope: Scope, button: HTMLButtonElement) {
    if (!key || sending.current.has(key) || draft) return;
    const commandId = globalThis.crypto.randomUUID();
    const trigger = button.closest<HTMLElement>('.message');
    if (trigger) triggers.current.set(key, trigger);
    opening.current.set(key, commandId);
    const span = messageSpan(message);
    const refs = span && readReferenceHistory(message.content, span);
    const references = refs && span ? message.content.slice(span[0], span[1]) : undefined;
    setDraft({
      messageId: message.id,
      message,
      sessionId: scope.sessionId,
      storeId: scope.storeId,
      editorId: commandId,
      commandId,
      text: message.deferredText ? '' : (refs?.body ?? message.content),
      references,
      loading: !!message.deferredText,
      hasAttachments: !!(references || message.images?.length || message.files?.length),
    });
    if (message.deferredText)
      void originalText(bridge, scope, message, () => {
        if (opening.current.get(key) !== commandId) throw Error('message_edit_source_changed');
      }).then(
        (text) =>
          setDraft((value) =>
            value?.commandId === commandId ? { ...value, text: text, loading: false } : value,
          ),
        () => {
          if (opening.current.get(key) === commandId)
            report(uiText('originalMessageUnreadableCancelAndReopenEditor'));
        },
      );
  }
  function closeDraft(restoreFocus: boolean) {
    if (!key || sending.current.has(key)) return;
    opening.current.delete(key);
    setDraft(undefined);
    const message = triggers.current.get(key);
    triggers.current.delete(key);
    if (restoreFocus)
      requestAnimationFrame(() =>
        message
          ?.querySelector<HTMLButtonElement>('[data-message-edit]')
          ?.focus({ preventScroll: true }),
      );
  }
  function cancel() {
    if (draft?.unknown) dismiss(editOutcomeUnknown());
    closeDraft(true);
  }
  function discardUnsent() {
    if (draft && !draft.unknown) closeDraft(false);
  }
  function cancelWaiting(scope: Scope) {
    if (!key || !draft || !sending.current.delete(key)) return;
    setDraft({ ...draft, sending: false, unknown: true });
    report(editOutcomeUnknown());
    void bridge
      .request({
        method: 'messageEdit.cancel',
        generation: scope.generation,
        sessionId: scope.sessionId,
        commandId: draft.commandId,
        messageId: draft.messageId,
      })
      .catch(() => {});
  }
  async function send(scope: Scope, model: NativeModelChoice | undefined, current: () => boolean) {
    if (
      !key ||
      !draft ||
      draft.loading ||
      sending.current.has(key) ||
      draft.sessionId !== scope.sessionId ||
      draft.storeId !== scope.storeId
    )
      return;
    const modelId = model?.modelId;
    if (modelId === undefined && !draft.unknown) return;
    if (!draft.text.trim() && !draft.hasAttachments) return;
    const attempt = Symbol();
    sending.current.set(key, attempt);
    report();
    const submission = draft.unknown
      ? draft
      : { ...draft, contextSelectionId: scope.contextSelectionId };
    setDraft({ ...submission, sending: true });
    const check = () => {
      if (!current()) throw Error('message_edit_source_changed');
    };
    let requested = false;
    try {
      check();
      const content = draft.references
        ? [draft.text, draft.references].filter(Boolean).join('\n\n')
        : draft.text;
      if (!draft.unknown) {
        const comments = draft.references
          ? readReferenceHistory(draft.references, [0, draft.references.length])?.items.map(
              (i) => i.comment,
            )
          : undefined;
        const reason = !fitsPromptBudget(draft.text, comments)
          ? 'promptAndCommentsTooLong'
          : (await exceedsMessageTokens(content))
            ? 'messageEnvelopeTooLong'
            : undefined;
        if (sending.current.get(key) !== attempt) return;
        check();
        if (reason) {
          setLimit({ id: draft.editorId, reason });
          setDraft({ ...submission, sending: false });
          return;
        }
      }
      requested = true;
      const target = {
        generation: scope.generation,
        sessionId: scope.sessionId,
        commandId: draft.commandId,
        messageId: draft.messageId,
      };
      const result = await nativeReadDeadline(
        bridge.request(
          !draft.unknown && modelId !== undefined
            ? {
                method: 'messageEdit.send',
                ...target,
                content,
                modelId,
                ...(model?.reasoningEffort === undefined
                  ? {}
                  : { reasoningEffort: model.reasoningEffort }),
              }
            : { method: 'messageEdit.lookup', ...target },
        ),
        25000,
      );
      if (sending.current.get(key) !== attempt) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'messageEdit.result' ||
        !('phase' in result)
      )
        throw Error('message_edit_outcome_unknown');
      if (result.phase === 'applied') {
        const inputCommandId = result.inputCommandId;
        if (result.sessionId !== scope.sessionId || inputCommandId !== target.commandId)
          throw Error('message_edit_outcome_unknown');
        // The replacement is already saved. Use its identity until history catches up.
        flushSync(() => {
          setAccepted((previous) => new Map(previous).set(key, { ...submission, inputCommandId }));
          setDraft(undefined);
        });
        opening.current.delete(key);
        triggers.current.delete(key);
      } else {
        setDraft({
          ...submission,
          commandId: result.phase === 'failed' ? crypto.randomUUID() : draft.commandId,
          sending: false,
          unknown: result.phase === 'unknown',
        });
        if (result.phase === 'unknown') report(editOutcomeUnknown());
        if (result.phase === 'failed') report(editError(result.error));
      }
    } catch (error) {
      if (sending.current.get(key) !== attempt) return;
      const code = (error as { code?: string })?.code;
      const uncertain = requested && (!code || code === 'native_request_failed');
      setDraft((value) =>
        value?.commandId === draft.commandId
          ? {
              ...value,
              commandId: uncertain || draft.unknown ? value.commandId : crypto.randomUUID(),
              sending: false,
              unknown: uncertain || draft.unknown,
            }
          : value,
      );
      report(uncertain || draft.unknown ? editOutcomeUnknown() : editError(code));
    } finally {
      if (sending.current.get(key) === attempt) sending.current.delete(key);
    }
  }
  function render(
    scope: Scope,
    model: NativeModelChoice | undefined,
    editBlockReason: string | undefined,
    current: () => boolean,
  ) {
    if (!draft) return null;
    const busy = !!draft.sending;
    const sendBlockReason = draft.unknown ? undefined : editBlockReason;
    const actionLabel = draft.unknown ? uiText('checkResendResult') : uiText('send');
    return (
      <form
        className="message-edit-form"
        aria-label={uiText('editAndResend')}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          if (sendBlockReason) report(sendBlockReason);
          else void send(scope, model, current);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            if (event.repeat) return;
            if (busy) cancelWaiting(scope);
            else cancel();
          }
        }}
      >
        {limit?.id === draft.editorId && (
          <MessageLimitDialog reason={limit.reason} close={() => setLimit(undefined)} />
        )}
        <Textarea
          aria-label={uiText('editUserMessage')}
          value={draft.text}
          rows={2}
          ref={(element) => {
            if (element && !draft.loading && focusedDraft.current !== draft.editorId) {
              focusedDraft.current = draft.editorId;
              element.focus({ preventScroll: true });
              const end = element.value.length;
              element.setSelectionRange(end, end);
            }
          }}
          readOnly={draft.loading || busy || draft.unknown}
          onChange={(event) => {
            const text = event.target.value;
            setDraft({ ...draft, text });
          }}
        />
        <div
          className="message-edit-actions"
          onClickCapture={(event) => {
            // Cancelling can move the lookup button under the same pointer.
            if (event.detail > 1) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          onKeyDownCapture={(event) => {
            if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        >
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={busy ? () => cancelWaiting(scope) : cancel}
          >
            {uiText('cancel')}
          </Button>
          <Button
            type="submit"
            variant="default"
            className="primary"
            size="sm"
            disabled={
              busy ||
              draft.loading ||
              (!sendBlockReason &&
                ((!draft.unknown && !model?.modelId) ||
                  (!draft.text.trim() && !draft.hasAttachments)))
            }
            aria-busy={busy}
            aria-disabled={!!sendBlockReason || undefined}
            aria-label={actionLabel}
          >
            {busy && <Spinner size={14} aria-hidden="true" />}
            {actionLabel}
          </Button>
        </div>
      </form>
    );
  }
  return {
    draft,
    busy: !!draft?.sending,
    acceptedTarget,
    acknowledge,
    discardUnsent,
    open,
    render,
  };
}
