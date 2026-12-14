import { BrowserTransportError } from '@kite-ai/agent/browser';
import type { Json } from '@kite-ai/agent/extensions';

type PendingInput = {
  lease: string;
  receipt: Promise<Json>;
  opened: ReturnType<typeof Promise.withResolvers<string>>;
  target?: string;
  responding?: boolean;
};

function inputResult(input: PendingInput) {
  return Promise.race([
    input.receipt.then((value) => ({ value })),
    input.opened.promise.then((target) => ({ target })),
  ]);
}

// Chromium can hold the input acknowledgement until a synchronous confirm
// returns. Keep the original operation alive while the model sees the prompt
// identity. The owner answers it or revokes the lease to cancel it.
export class InputDialog {
  private current?: PendingInput;

  async track(lease: string, send: () => Promise<Json>) {
    if (this.current) throw new BrowserTransportError('browser_native_busy', false);
    const receipt = send();
    const input: PendingInput = { lease, receipt, opened: Promise.withResolvers<string>() };
    this.current = input;
    try {
      const result = await inputResult(input);
      if ('value' in result) return result.value;
      input.target = result.target;
      return { success: true, data: { dialogOpened: true } };
    } finally {
      if (!input.target && this.current === input) this.current = undefined;
    }
  }
  async opening(lease: string, list: () => Promise<{ dialogRef: string }[]>) {
    const input = this.current;
    if (!input || input.lease !== lease || (input.target && !input.responding)) return;
    const waiting = input.opened;
    const dialogs = await list();
    if (this.current !== input || input.opened !== waiting || dialogs.length !== 1) return;
    const ref = dialogs[0]!.dialogRef;
    if (typeof ref === 'string' && ref && ref !== input.target) waiting.resolve(ref);
  }
  pending(lease: string) {
    return this.current?.lease === lease && !!this.current.target;
  }
  revoked(lease: string, dismissedDialogRef: unknown) {
    const input = this.current;
    if (!input?.target) return true;
    // Only an unanswered dialog is eligible. A dispatched response with a
    // missing input receipt remains uncertain even if the page later closes.
    if (input.lease !== lease || input.responding || dismissedDialogRef !== input.target)
      return false;
    this.current = undefined;
    return true;
  }
  async respond(
    lease: string,
    target: string,
    answer: () => Promise<void>,
    list: () => Promise<{ dialogRef: string }[]>,
  ): Promise<undefined | { dialogOpened: true }> {
    const input = this.current;
    if (input) {
      if (input.lease !== lease || input.target !== target || input.responding)
        throw new BrowserTransportError('browser_page_dialog_stale', false);
      input.responding = true;
      // An edit can clear and then populate a field. Start listening before
      // the first decision so an immediate successor cannot be lost.
      input.opened = Promise.withResolvers<string>();
    }
    await answer();
    try {
      if (input) {
        const next = await inputResult(input);
        if ('target' in next) {
          input.target = next.target;
          input.responding = false;
          return { dialogOpened: true };
        }
        const result = next.value;
        if (
          !result ||
          typeof result !== 'object' ||
          Array.isArray(result) ||
          result.success !== true
        )
          throw Error();
      }
      // The default driver may have acknowledged a click as soon as its
      // first confirm opened. The original input can therefore settle before
      // the next opening reaches the event poll. Read Main's current identity,
      // never the paused document. A later decision still needs a fresh list.
      const dialogs = await list();
      if (!Array.isArray(dialogs) || dialogs.length > 1) throw Error();
      const ref = dialogs[0]?.dialogRef;
      if (dialogs.length && (typeof ref !== 'string' || !ref || ref === target)) throw Error();
      if (this.current === input) this.current = undefined;
      return ref ? { dialogOpened: true } : undefined;
    } catch {
      // A lost input receipt or an unconfirmed successor after dispatch
      // cannot authorize repeating the decision.
      throw new BrowserTransportError('browser_action_interrupted', true);
    }
  }
}
