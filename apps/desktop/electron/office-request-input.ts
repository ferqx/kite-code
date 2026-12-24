import { OfficeRequestControls } from '@kite-ai/ui/desktop/office-controls';
import officeControlsCss from '@kite-ai/ui/desktop/office-controls.css' with { type: 'text' };
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { OfficeRequestOutcome } from '../src/output-files-bridge';
import { isolatedPreviewChromeCss as officeChromeCss } from './isolated-preview-chrome';
import { nativeText } from './native-copy';
import { nativeLocale } from './native-language-host';

export { officeChromeCss };
export const inlineConversationHeight = 244;

const requestLabels = () => ({
  draft: nativeText('referenceDraft'),
  close: nativeText('closeChangeRequest'),
  closeHint: nativeText('closeTheEditorWithoutWithdrawingTheSentRequest'),
  unknown: nativeText('deliveryUnconfirmed'),
  retry: nativeText('notSentCheckChatStatusAndTryAgain'),
  cancel: nativeText('cancelChangeRequest'),
  cancelHint: nativeText('escToCancel'),
  title: nativeText('askTheAgentForChanges'),
  label: nativeText('requestedChanges'),
  hint: nativeText('sendShortcutHint'),
  placeholder: nativeText('describeTheChanges'),
  send: nativeText('send'),
});
/** Runs only in a separate trusted, script-free input view, never the Office document. */
function installOfficeRequest(
  label: string,
  labels: ReturnType<typeof requestLabels>,
  inline: boolean,
  cn: boolean,
  conversationHeight: number,
) {
  const input = document.querySelector('textarea')!;
  const status = document.querySelector('[role="status"]')!;
  const send = document.querySelector<HTMLButtonElement>('[data-send]')!;
  const cancel = document.querySelector<HTMLButtonElement>('[data-cancel]')!;
  document.querySelector('.request')!.setAttribute('aria-label', labels.title);
  input.setAttribute('aria-label', labels.label);
  input.title = labels.hint;
  input.placeholder = labels.placeholder;
  const draft = document.querySelector<HTMLButtonElement>('[data-draft]')!;
  const form = document.querySelector<HTMLElement>('.request')!;
  const location = document.querySelector<HTMLElement>('[data-location]')!;
  location.textContent = label;
  const icons = document.querySelector<HTMLTemplateElement>('[data-inline-icons]')!.content;
  const icon = (name: string) => icons.querySelector('[data-' + name + '-icon]')!.cloneNode(true);
  const arrow = send.querySelector('svg')!;
  const log = document.createElement('div');
  let follow = true;
  let lastTop = 0;
  const revealLatest = () => {
    follow = true;
    log.scrollTop = log.scrollHeight;
    lastTop = log.scrollTop;
  };
  // Never derive the expanded host size from a log constrained by that same host.
  const height = () =>
    inline && log.childElementCount ? conversationHeight : document.body.scrollHeight;
  if (inline) {
    draft.remove();
    input.maxLength = 2000;
    input.placeholder = cn ? '提问或输入修改要求…' : 'Ask a question or request an edit…';
    input.setAttribute('aria-label', cn ? '提问或修改' : 'Ask or edit');
    form.classList.add('inline-ai');
    form.setAttribute('aria-label', cn ? '请求修改' : 'Request edit');
    location.hidden = false;
    location.prepend(icon('location'));
    log.setAttribute('role', 'log');
    log.setAttribute('aria-label', cn ? '修改记录' : 'Edit history');
    log.tabIndex = 0;
    form.prepend(log);
    form.append(cancel);
    // Resizing the host or growing a multiline draft shrinks the log. Keep the
    // latest reply in view unless the reader has scrolled back to an older one.
    if (typeof ResizeObserver !== 'undefined') {
      log.onscroll = () => {
        if (log.scrollHeight - log.scrollTop - log.clientHeight < 2) follow = true;
        else if (log.scrollTop < lastTop) follow = false;
        lastTop = log.scrollTop;
      };
      const resize = new ResizeObserver(() => {
        if (follow) revealLatest();
      });
      resize.observe(log);
      window.addEventListener('pagehide', () => resize.disconnect(), { once: true });
    }
  }
  const sendLabel = inline ? (cn ? '发送' : 'Send') : labels.send;
  send.title = sendLabel;
  send.setAttribute('aria-label', send.title);
  draft.title = labels.draft;
  draft.setAttribute('aria-label', labels.draft);
  const syncActions = () => {
    send.disabled = inline ? applying || (!locked && !input.value.trim()) : locked;
    draft.disabled = locked;
    if (inline) {
      cancel.disabled = applying;
      form.toggleAttribute('data-busy', locked);
      send.title = locked ? (cn ? '停止' : 'Stop') : sendLabel;
      send.setAttribute('aria-label', send.title);
      if (locked) send.replaceChildren(icon('stop'));
      else if (!arrow.isConnected) send.replaceChildren(arrow);
    }
  };
  cancel.title = inline ? (cn ? '关闭' : 'Close') : labels.cancelHint;
  cancel.setAttribute('aria-label', inline ? cancel.title : labels.cancel);
  status.textContent = '';
  let composing = false;
  let serial = 0;
  let cancelled = false;
  let locked = false;
  let applying = false;
  let stopped = 0;
  let pending: { serial: number; prompt: string; draft?: true } | undefined;
  const finish = (state: 'accepted' | 'failed' | 'stopped', message: string) => {
    const answer = document.createElement('div');
    answer.dataset.answer = state;
    answer.append(icon(state === 'stopped' ? 'stop' : 'answer'), document.createTextNode(message));
    log.lastElementChild!.append(answer);
    status.replaceChildren();
    if (state === 'accepted') {
      input.value = '';
      input.placeholder = cn ? '继续提问或修改…' : 'Ask or edit further…';
    }
    pending = undefined;
    applying = false;
    locked = false;
    input.readOnly = false;
    syncActions();
    if (follow) revealLatest();
    input.focus({ preventScroll: true });
  };
  const stop = () => {
    if (!pending || applying) return;
    stopped = pending.serial;
    finish('stopped', cn ? '已停止' : 'Stopped');
  };
  const submit = (toDraft = false) => {
    if (locked || composing || (inline && (toDraft || !input.value.trim()))) return;
    locked = true;
    pending = {
      serial: ++serial,
      prompt: input.value.trim() ? input.value : '',
      ...(toDraft ? { draft: true as const } : {}),
    };
    input.readOnly = true;
    syncActions();
    status.textContent = '';
    if (inline) {
      const turn = document.createElement('div');
      const question = document.createElement('div');
      question.dataset.prompt = '';
      question.textContent = pending.prompt;
      turn.append(question);
      log.append(turn);
      if (log.childElementCount > 4) log.firstElementChild!.remove();
      status.append(icon('answer'), cn ? '正在思考…' : 'Thinking…');
      revealLatest();
      return;
    }
    cancel.setAttribute('aria-label', labels.close);
    cancel.title = labels.closeHint;
  };
  // Some Chromium IME commits leave the caret before the committed text.
  // Only repair that collapsed position, never a live candidate or selection.
  let insertionStart = -1;
  input.addEventListener('beforeinput', (e) => {
    insertionStart =
      e.isTrusted && (e.inputType === 'insertText' || e.inputType === 'insertCompositionText')
        ? input.selectionStart
        : -1;
  });
  const advanceCaret = (text: string | null) => {
    const start = insertionStart;
    insertionStart = -1;
    if (
      text &&
      start >= 0 &&
      input.selectionStart === input.selectionEnd &&
      (input.selectionStart === start || input.selectionStart === 0) &&
      input.value.startsWith(text, start)
    ) {
      input.setSelectionRange(start + text.length, start + text.length);
    }
  };
  input.addEventListener('compositionstart', (e) => {
    if (e.isTrusted) composing = true;
  });
  input.addEventListener('compositionend', (e) => {
    if (e.isTrusted) composing = false;
    // A trusted beforeinput recorded the position. Keep the submission guard independent.
    advanceCaret(e.data);
  });
  input.addEventListener('keyup', (e) => {
    // Some native IMEs expose compositionend as untrusted in an isolated world.
    // A trusted release outside composition closes that keyboard phase instead.
    // Never submit here: the candidate-confirming press has already been ignored.
    if (composing && e.isTrusted && e.target === input && e.isComposing === false)
      composing = false;
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (!e.isTrusted) return;
      if (e.key === 'Escape' && !composing && !e.isComposing) {
        e.preventDefault();
        if (e.repeat) return;
        if (inline && locked) stop();
        else cancelled = true;
      } else if (
        e.target === input &&
        e.key === 'Enter' &&
        !e.shiftKey &&
        !e.isComposing &&
        !composing &&
        e.keyCode !== 229
      ) {
        e.preventDefault();
        if (!e.repeat) submit();
      }
    },
    true,
  );
  draft.addEventListener('click', (e) => {
    if (e.isTrusted) submit(true);
  });
  send.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    if (inline && locked) stop();
    else submit();
  });
  cancel.addEventListener('click', (e) => {
    if (e.isTrusted && !applying) cancelled = true;
  });
  input.addEventListener('input', (event) => {
    if (inline) syncActions();
    if (event.isTrusted && event instanceof InputEvent && !event.isComposing)
      advanceCaret(event.data);
    if (!locked) status.textContent = '';
  });
  (globalThis as unknown as { kiteOfficeRequest: unknown }).kiteOfficeRequest = {
    read: () => ({
      ...(document.body.scrollHeight ? { height: height() } : {}),
      cancelled,
      ...(stopped ? { stopped } : {}),
      ...(pending ? { pending } : {}),
    }),
    claim: (id: number) => {
      if (!inline || cancelled || applying || pending?.serial !== id) return false;
      applying = true;
      syncActions();
      return true;
    },
    settle: (id: number, outcome: OfficeRequestOutcome) => {
      if (!pending || pending.serial !== id) return;
      if (inline) {
        const accepted = outcome.status === 'accepted';
        finish(
          accepted ? 'accepted' : 'failed',
          outcome.message || (accepted ? (cn ? '已修改' : 'Updated') : labels.retry),
        );
        return height();
      }
      if (outcome.status === 'accepted') {
        cancelled = true;
        return;
      }
      status.textContent =
        outcome.message || (outcome.status === 'unknown' ? labels.unknown : labels.retry);
      if (outcome.status === 'failed') {
        pending = undefined;
        locked = false;
        input.readOnly = false;
        syncActions();
        cancel.setAttribute('aria-label', labels.cancel);
        cancel.title = labels.cancelHint;
        input.focus({ preventScroll: true });
      }
      return document.body.scrollHeight;
    },
  };
  syncActions();
  input.focus();
}
export const officeRequestWorld = 1005;
export const officeRequestInstallScript = (label: string, inline = false) =>
  `(${installOfficeRequest.toString()})(${JSON.stringify(label)},${JSON.stringify(requestLabels())},${inline},${nativeLocale().startsWith('zh')},${inlineConversationHeight})`;
export const officeRequestReadScript = 'globalThis.kiteOfficeRequest?.read()';
export const officeRequestSettleScript = (serial: number, outcome: OfficeRequestOutcome) =>
  `globalThis.kiteOfficeRequest?.settle(${JSON.stringify(serial)},${JSON.stringify(outcome)})`;
export const officeRequestHtml = `<!doctype html><html class="kite-office-chrome kite-file-preview-chrome"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'"><style>
${officeChromeCss}
${officeControlsCss}
:root{background:transparent;overflow:hidden}*{box-sizing:border-box}body{margin:0;padding:5px;background:transparent;overflow:hidden}
.request{padding:6px 8px 6px 14px;border-radius:22px;background:var(--office-composer);display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px;align-items:center}
[data-slot=button-group]{display:flex;gap:4px;align-self:end;justify-self:end}
.request button[data-slot]{width:32px;height:32px;border-radius:50%}
@media(prefers-reduced-motion:no-preference){button{transition:background-color .1s}}
/* The native view can start at zero width. Never size the editor from wrapped placeholder text. */
.request textarea.ui-form-control{field-sizing:content;min-height:20px;max-height:100px;background:transparent;color:inherit;padding:0}
textarea:placeholder-shown{height:20px;overflow:hidden}
@media(min-width:1px) and (max-width:239px){
  .request{grid-template-columns:minmax(0,1fr);padding:10px 8px 6px 12px;border-radius:16px}
  .request textarea.ui-form-control{max-height:80px}
}
[role=status]{grid-column:1/-1;font:13px/18px var(--office-font);overflow-wrap:anywhere;max-height:54px;overflow:auto;scrollbar-width:none}
[role=status]:empty{display:none}
.request.inline-ai{grid-template-columns:minmax(0,1fr) 28px;gap:2px 8px;padding:5px 9px 8px 14px;background:var(--office-card);border:1px solid var(--office-border);border-radius:17px}
.request.inline-ai:has([role=log]:not(:empty)){height:calc(100vh - 10px);grid-template-rows:auto minmax(0,1fr) auto}
.request.inline-ai:has([role=log]:not(:empty)) textarea.ui-form-control{max-height:clamp(20px,calc(100vh - 112px),80px)}
.inline-ai [data-location]{grid-area:1/1;color:var(--office-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.inline-ai [data-location] svg{vertical-align:-2px;margin-right:7px}
.inline-ai [data-cancel]{grid-area:1/2;color:var(--office-muted)}
.inline-ai [role=log]{grid-area:2/1/3/-1;align-self:stretch;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:none;outline-offset:-2px;border-bottom:1px solid var(--office-border);margin:2px 3px 5px 0;line-height:19px}
.inline-ai [role=log]:empty{display:none}
.inline-ai [role=log]>div{display:flex;flex-direction:column;align-items:start;gap:8px;padding:2px 0 11px;overflow-wrap:anywhere}
.inline-ai [data-prompt]{align-self:end;background:var(--office-selected);border-radius:12px 12px 3px 12px;max-width:90%;white-space:pre-wrap;padding:5px 10px}
.inline-ai [data-answer],.inline-ai [role=status]:not(:empty){display:flex;align-items:flex-start;gap:8px;max-width:100%;white-space:pre-wrap}
.inline-ai [data-answer] svg,.inline-ai [role=status] svg{flex:none;margin-top:3px;color:light-dark(#2261a8,#9ecaff)}
.inline-ai [data-answer=stopped],.inline-ai [data-answer=stopped] svg,.inline-ai [role=status]{color:var(--office-muted)}
.inline-ai [data-answer=failed]{color:light-dark(#b42318,#ffaca2)}
.inline-ai [data-slot=button-group]{grid-area:3/2}
.inline-ai textarea,.inline-ai [role=status]{grid-area:3/1}
.inline-ai[data-busy] textarea{display:none}
.request.inline-ai button[data-slot]{height:28px;width:28px}
@media(forced-colors:active){textarea:focus-visible{outline:1px solid Highlight}}
</style></head><body><section class="request"><span data-location hidden></span>${renderToStaticMarkup(createElement(OfficeRequestControls))}<span role="status"></span></section></body></html>`;
