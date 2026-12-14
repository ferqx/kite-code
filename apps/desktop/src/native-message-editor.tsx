import type { Message } from '@kite-ai/client';
import { Button, Spinner, Textarea } from '@kite-ai/ui/desktop';
import { useCallback, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { readNativeBodyChunks } from './native-body-chunks';
import type { NativeBridge } from './native-bridge';
import type { NativeModelChoice } from './native-model-picker';
import { nativeReadDeadline } from './native-read-deadline';
import { visualPlainText } from './visualize/legacy';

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
  if (!Number.isSafeInteger(byteLength) || byteLength > 1048576 || byteLength <= 0) throw invalid();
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
  if (code === 'message_edit_attachment_unavailable') return '原附件已不可用，未重发消息。';
  if (code?.includes('artifact') || code?.includes('attachment'))
    return '原附件暂不可读取，编辑内容已保留，请重试。';
  if (code === 'context_execution_unsettled' || code === 'session_busy')
    return '原会话还有任务或消息尚未处理完。请等它们结束后再重发。';
  if (code === 'workspace_identity_unavailable') return '当前工作区不可用。请核对工作区后再重发。';
  if (code === 'model_unavailable') return '所选模型暂不可用。请选择可用模型后再重发。';
  if (code === 'context_boundary_unpaired')
    return '这条消息之前的工具记录不完整。请选择其他消息重发。';
  if (code === 'native_selection_changed' || code === 'context_selection_changed')
    return '会话状态已变化，编辑内容已保留。请重试。';
  if (code === 'message_edit_cancelled') return '已停止本次发送，编辑内容已保留。';
  if (code === 'message_edit_source_changed' || code === 'context_boundary_invalid')
    return '这条消息的会话位置已变化，请重新打开编辑。';
  return '消息未重新发送，草稿已保留。';
}

type AcceptedEdit = Pick<
  Draft,
  'storeId' | 'sessionId' | 'message' | 'text' | 'contextSelectionId'
> & {
  inputCommandId: string;
};

const editOutcomeUnknown = '重发结果待确认。请点击「查询重发结果」。';

export function useNativeMessageEditor(
  bridge: NativeBridge,
  scope: Scope | undefined,
  report: (message?: string) => void,
) {
  const key = scope && JSON.stringify([scope.storeId, scope.sessionId]);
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
    setDraft({
      messageId: message.id,
      message,
      sessionId: scope.sessionId,
      storeId: scope.storeId,
      editorId: commandId,
      commandId,
      text: message.deferredText ? '' : visualPlainText(message.content, 'draft'),
      loading: !!message.deferredText,
      hasAttachments: !!(message.images?.length || message.files?.length),
    });
    if (message.deferredText)
      void originalText(bridge, scope, message, () => {
        if (opening.current.get(key) !== commandId) throw Error('message_edit_source_changed');
      }).then(
        (text) =>
          setDraft((value) =>
            value?.commandId === commandId
              ? { ...value, text: visualPlainText(text, 'draft'), loading: false }
              : value,
          ),
        () => {
          if (opening.current.get(key) === commandId)
            report('无法读取原消息全文。请取消后重新打开编辑。');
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
          ?.querySelector<HTMLButtonElement>('[aria-label="编辑并重发"]')
          ?.focus({ preventScroll: true }),
      );
  }
  function cancel() {
    closeDraft(true);
  }
  function discardUnsent() {
    if (draft && !draft.unknown) closeDraft(false);
  }
  function cancelWaiting(scope: Scope) {
    if (!key || !draft || !sending.current.delete(key)) return;
    setDraft({ ...draft, sending: false, unknown: true });
    report(editOutcomeUnknown);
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
                content: draft.text,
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
        if (result.phase === 'unknown') report(editOutcomeUnknown);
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
      report(uncertain || draft.unknown ? editOutcomeUnknown : editError(code));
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
    const actionLabel = draft.unknown ? '查询重发结果' : '发送';
    return (
      <form
        className="message-edit-form"
        aria-label="编辑并重发"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          if (sendBlockReason) report(sendBlockReason);
          else void send(scope, model, current);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            if (busy) cancelWaiting(scope);
            else cancel();
          }
        }}
      >
        <Textarea
          aria-label="编辑用户消息"
          value={draft.text}
          rows={2}
          ref={(element) => {
            if (element && focusedDraft.current !== draft.editorId) {
              focusedDraft.current = draft.editorId;
              element.focus({ preventScroll: true });
            }
          }}
          readOnly={draft.loading || busy || draft.unknown}
          onChange={(event) => {
            const text = event.target.value;
            setDraft({ ...draft, text });
          }}
        />
        <div className="message-edit-actions">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={busy ? () => cancelWaiting(scope) : cancel}
          >
            取消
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
