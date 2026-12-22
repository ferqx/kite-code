import type { OfficeRequestOutcome } from '../src/output-files-bridge';
import { isolatedPreviewChromeCss as officeChromeCss } from './isolated-preview-chrome';
import { nativeText } from './native-copy';

export { officeChromeCss };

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
function installOfficeRequest(label: string, labels: ReturnType<typeof requestLabels>) {
  const input = document.querySelector('textarea')!;
  const status = document.querySelector('[role="status"]')!;
  const send = document.querySelector<HTMLButtonElement>('[data-send]')!;
  const cancel = document.querySelector<HTMLButtonElement>('[data-cancel]')!;
  document.querySelector('.request')!.setAttribute('aria-label', labels.title);
  input.setAttribute('aria-label', labels.label);
  input.title = labels.hint;
  input.placeholder = labels.placeholder;
  const draft = document.querySelector<HTMLButtonElement>('[data-draft]')!;
  send.title = labels.send;
  send.setAttribute('aria-label', labels.send);
  draft.title = labels.draft;
  draft.setAttribute('aria-label', labels.draft);
  const resize = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(105, input.scrollHeight)}px`;
    send.disabled = locked;
    draft.disabled = locked;
  };
  cancel.setAttribute('aria-label', labels.cancel);
  cancel.title = labels.cancelHint;
  document.querySelector('[data-location]')!.textContent = label;
  status.textContent = '';
  let composing = false;
  let serial = 0;
  let cancelled = false;
  let locked = false;
  let pending: { serial: number; prompt: string; draft?: true } | undefined;
  const submit = (toDraft = false) => {
    if (locked || composing) return;
    locked = true;
    pending = {
      serial: ++serial,
      prompt: input.value.trim() ? input.value : '',
      ...(toDraft ? { draft: true as const } : {}),
    };
    input.readOnly = true;
    send.disabled = true;
    draft.disabled = true;
    status.textContent = '';
    cancel.setAttribute('aria-label', labels.close);
    cancel.title = labels.closeHint;
  };
  input.addEventListener('compositionstart', (e) => {
    if (e.isTrusted) composing = true;
  });
  input.addEventListener('compositionend', (e) => {
    if (e.isTrusted) composing = false;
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
        cancelled = true;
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
    if (e.isTrusted) submit();
  });
  cancel.addEventListener('click', (e) => {
    if (e.isTrusted) cancelled = true;
  });
  input.addEventListener('input', () => {
    resize();
    if (!locked) status.textContent = '';
  });
  (globalThis as unknown as { kiteOfficeRequest: unknown }).kiteOfficeRequest = {
    read: () => ({
      ...(document.body.scrollHeight ? { height: document.body.scrollHeight } : {}),
      cancelled,
      ...(pending ? { pending } : {}),
    }),
    settle: (id: number, outcome: OfficeRequestOutcome) => {
      if (!pending || pending.serial !== id) return;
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
        resize();
        cancel.setAttribute('aria-label', labels.cancel);
        cancel.title = labels.cancelHint;
        input.focus();
      }
    },
  };
  resize();
  input.focus();
}
export const officeRequestWorld = 1005;
export const officeRequestInstallScript = (label: string) =>
  `(${installOfficeRequest.toString()})(${JSON.stringify(label)},${JSON.stringify(requestLabels())})`;
export const officeRequestReadScript = 'globalThis.kiteOfficeRequest?.read()';
export const officeRequestSettleScript = (serial: number, outcome: OfficeRequestOutcome) =>
  `globalThis.kiteOfficeRequest?.settle(${JSON.stringify(serial)},${JSON.stringify(outcome)})`;
export const officeRequestHtml = `<!doctype html><html class="kite-office-chrome"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'"><style>
${officeChromeCss}
:root{background:transparent}*{box-sizing:border-box}body{margin:0;padding:5px;background:transparent}
.request{padding:6px 8px 6px 14px;border-radius:22px;background:var(--office-composer);display:grid;grid-template-columns:minmax(0,1fr) auto auto auto;gap:4px;align-items:center}
button{width:32px;height:32px;border-radius:50%;background:transparent;color:inherit;cursor:pointer;font:20px system-ui;border:none}button:focus-visible{outline:2px solid currentColor}button:active:not(:disabled){opacity:.8}@media(prefers-reduced-motion:no-preference){button{transition:background-color .1s}}button:hover:not(:disabled){background:var(--office-hover)}[data-send]{background:var(--office-primary);color:var(--office-primary-foreground)}button:disabled{opacity:.45;cursor:default}textarea{resize:none;border:none;background:transparent;color:inherit;font:14px/21px var(--office-font);outline:none;padding:0;min-width:0}[role=status]{grid-column:1/-1;font:12px/18px var(--office-font);overflow-wrap:anywhere}[role=status]:empty{display:none}
@media(forced-colors:active){textarea:focus-visible{outline:1px solid Highlight}}
</style></head><body><section class="request"><span data-location hidden></span><textarea rows="1" spellcheck="false"></textarea><button data-cancel>×</button><button data-draft>⊕</button><button data-send>↑</button><span role="status"></span></section></body></html>`;
