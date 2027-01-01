import type { BrowserControlPhase } from '../browser-lease';

type Reply = (accept: boolean, value: string) => void;

// The pinned Electron WebContents implementation installs its MessageBox
// listener before a guest is returned to us. Route only this new guest's
// listener. Never patch dialog.showMessageBox, the root or another tab.
export function pageDialogs(
  contents: NodeJS.EventEmitter,
  phase: () => BrowserControlPhase | undefined,
) {
  const event = '-run-dialog';
  const originals = contents.listeners(event);
  let sequence = 0;
  let pending: Reply | undefined;
  let dismissal: ((ok: boolean) => void) | undefined;
  const cancel = () => {
    const reply = pending;
    pending = undefined;
    reply?.(false, '');
  };
  if (originals.length === 1) {
    const native = originals[0] as (...args: unknown[]) => void;
    contents.removeListener(event, native);
    contents.on(event, (info: { dialogType: string }, answer: Reply) => {
      sequence++;
      const state = phase();
      if (!state || state === 'human' || state === 'armed')
        return native.call(contents, info, answer);
      // Acquisition, revocation and an unsupported dialog cannot invite a
      // native response on behalf of either user or agent.
      if (
        state !== 'agent' ||
        !['alert', 'confirm', 'prompt'].includes(info.dialogType) ||
        pending ||
        dismissal
      ) {
        answer(false, '');
        return;
      }
      // Chromium also notifies Main's Page domain. Keep the native callback
      // alive until that exact control lease responds or is revoked.
      pending = answer;
    });
    contents.on('-cancel-dialogs', () => {
      pending = undefined;
    });
    contents.on('destroyed', () => {
      pending = undefined;
      dismissal?.(false);
    });
  }
  return {
    get ready() {
      return originals.length === 1;
    },
    get sequence() {
      return sequence;
    },
    closed(result?: unknown) {
      pending = undefined;
      dismissal?.(result === false);
    },
    async dismissOnRevoke() {
      if (!pending || dismissal || phase() !== 'revoking') return false;
      const original = sequence;
      const receipt = Promise.withResolvers<boolean>();
      dismissal = receipt.resolve;
      const timer = setTimeout(() => receipt.resolve(false), 1000);
      try {
        cancel();
        return (await receipt.promise) && sequence === original && phase() === 'revoking';
      } finally {
        clearTimeout(timer);
        dismissal = undefined;
      }
    },
    cancel,
  };
}
