import { setTimeout as delay } from 'node:timers/promises';
import {
  BrowserTransportError,
  browserWaitMaximumMs,
  type NativeBrowserTransport,
  verificationPrompt,
} from '@kite-ai/agent/browser';
import type { Json } from '@kite-ai/agent/extensions';
import { AccessibleDocument, type DocumentState } from './accessibility';
import {
  denied,
  inputContext,
  operateElement,
  pressKey,
  type SendCommand,
  scrollPoint,
} from './inputs';

/** An internal port for one exact Main-owned document. Never serialized to the worker. */
export interface OwnedDocumentPort {
  readonly changes?: EventTarget;
  watch?(navigation: number): () => void;
  read(signal: AbortSignal): Promise<DocumentState>;
  send(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
    navigation?: number,
  ): Promise<unknown>;
}

function unchanged(before: DocumentState, after: DocumentState) {
  if (before.navigation !== after.navigation || before.url !== after.url)
    denied('browser_page_observation_changed');
}

function sameWebOrigin(first: string, second: string) {
  try {
    const urls = [new URL(first), new URL(second)];
    return (
      urls.every(
        (url) => ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password,
      ) && urls[0]!.origin === urls[1]!.origin
    );
  } catch {
    return false;
  }
}

// Use only the current document's same-origin Navigation entries. The host
// supplies a direction, never an arbitrary URL, protocol command or history key.
const traverse = `function (delta) {
  const current=navigation.currentEntry;
  const target=current && navigation.entries()[current.index+delta];
  if (!target || !target.url) return null;
  const url=new URL(target.url);
  if (!/^https?:$/.test(url.protocol) || url.origin!==location.origin || url.username || url.password) return null;
  navigation.traverseTo(target.key);
  return target.url;
}`;

/** An AX update is only a reason to read again. Bind every observation to
 * the original lease and navigation, including across missed notifications. */
export async function waitForPageText(
  port: OwnedDocumentPort,
  text: string,
  timeout: number,
  signal: AbortSignal,
) {
  if (
    typeof text !== 'string' ||
    !text ||
    text.length > 1024 ||
    !Number.isInteger(timeout) ||
    timeout < 1 ||
    timeout > browserWaitMaximumMs
  )
    denied('browser_control_arguments_invalid');
  const document = new AccessibleDocument();
  const deadline = performance.now() + timeout;
  const original = await port.read(signal);
  const stopWatching = port.watch?.(original.navigation);
  let changed = Promise.withResolvers<void>();
  const notify = () => changed.resolve();
  port.changes?.addEventListener('change', notify);
  try {
    for (;;) {
      signal.throwIfAborted();
      const start = performance.now();
      const raw = await port.send('Accessibility.getFullAXTree', {}, signal, original.navigation);
      const current = await port.read(signal);
      signal.throwIfAborted();
      unchanged(original, current);
      const data = document.observe(raw, current);
      if (verificationPrompt(data.snapshot, data.title) || document.hasText(text)) return data;
      const remaining = deadline - performance.now();
      if (remaining <= 0) return { ...data, waitExpired: true };
      // Arm before the read so a change racing a snapshot is never lost.
      // A quiet or unsupported page gets a periodic read and one at expiry.
      const timer = setTimeout(notify, Math.min(remaining, 2000));
      signal.addEventListener('abort', notify, { once: true });
      try {
        await changed.promise;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', notify);
      }
      signal.throwIfAborted();
      const throttle = Math.min(deadline, start + 250) - performance.now();
      if (throttle > 0) await delay(throttle, undefined, { signal });
      changed = Promise.withResolvers<void>();
    }
  } finally {
    port.changes?.removeEventListener('change', notify);
    stopWatching?.();
  }
}

export function createPageDriver(port: OwnedDocumentPort): NativeBrowserTransport {
  const document = new AccessibleDocument();
  const stop = new AbortController();
  const completion = Promise.withResolvers<{ confirmed: boolean }>();
  const linked = (signal: AbortSignal) => AbortSignal.any([stop.signal, signal]);
  const commands =
    (signal: AbortSignal, navigation?: number): SendCommand =>
    async (method, params) => {
      signal.throwIfAborted();
      return port.send(method, params, signal, navigation);
    };
  async function snapshot(signal: AbortSignal) {
    const observe = async (before: DocumentState) => {
      const result = await commands(signal, before.navigation)('Accessibility.getFullAXTree', {});
      unchanged(before, await port.read(signal));
      signal.throwIfAborted();
      return document.observe(result, before);
    };
    const before = await port.read(signal);
    try {
      return await observe(before);
    } catch (error) {
      if (
        !(error instanceof BrowserTransportError) ||
        !['browser_page_observation_changed', 'browser_page_read_stale'].includes(error.message)
      )
        throw error;
      // The Desktop transport serializes native operations, so no later
      // successful observation can be discarded by clearing these stale refs.
      document.clear();
      signal.throwIfAborted();
      // The port remains bound to the original Main-owned lease and incarnation.
      // Take one newly pinned read after a same-origin navigation, never another
      // input, history action, wait, or document navigation.
      const current = await port.read(signal);
      if (current.navigation <= before.navigation || !sameWebOrigin(before.url, current.url))
        throw error;
      return observe(current);
    }
  }
  async function capturePng(signal: AbortSignal) {
    const before = await port.read(signal);
    const response = (await commands(signal, before.navigation)('Page.captureScreenshot', {
      format: 'png',
    })) as { data?: string };
    unchanged(before, await port.read(signal));
    if (typeof response?.data !== 'string') denied('browser_capture_image_invalid');
    const bytes = Buffer.from(response.data, 'base64');
    if (
      bytes.length < 24 ||
      bytes.readUInt32BE(0) !== 0x89504e47 ||
      bytes.readUInt32BE(4) !== 0x0d0a1a0a ||
      bytes.readUInt32BE(12) !== 0x49484452
    )
      denied('browser_capture_image_invalid');
    const width = bytes.readUInt32BE(16),
      height = bytes.readUInt32BE(20);
    if (!width || !height || width > 1920 || height > 1080) denied('browser_capture_image_invalid');
    return { data: response.data, width, height };
  }
  async function history(
    action: 'back' | 'forward' | 'reload',
    before: DocumentState,
    signal: AbortSignal,
  ) {
    const send = commands(signal, before.navigation);
    let expected = before.url;
    if (action === 'reload') await send('Page.reload', {});
    else {
      const executionContextId = await inputContext(send);
      const response = (await send('Runtime.callFunctionOn', {
        executionContextId,
        functionDeclaration: traverse,
        returnByValue: true,
        arguments: [{ value: action === 'back' ? -1 : 1 }],
      })) as { exceptionDetails?: unknown; result?: { value?: unknown } };
      if (!response?.exceptionDetails && response?.result?.value === null)
        denied('browser_history_unavailable');
      if (response?.exceptionDetails || typeof response?.result?.value !== 'string')
        throw new BrowserTransportError('browser_action_interrupted', true);
      expected = response.result.value;
    }
    document.clear();
    // After dispatch neither a stale read nor a timeout proves no traversal.
    // A new navigation, a ready document and the destination must all agree.
    try {
      const waiting = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
      for (;;) {
        const next = await port.read(waiting);
        if (next.navigation > before.navigation) {
          await commands(waiting, next.navigation)('Page.getFrameTree', {});
          const ready = await port.read(waiting);
          if (ready.navigation !== next.navigation || ready.url !== expected) throw Error();
          return { url: ready.url, title: ready.title };
        }
        await delay(25, undefined, { signal: waiting });
      }
    } catch {
      throw new BrowserTransportError('browser_action_interrupted', true);
    }
  }
  async function perform(command: Record<string, Json>, signal: AbortSignal): Promise<Json> {
    const action = command.action;
    signal.throwIfAborted();
    if (action === 'launch') {
      await commands(signal)('Page.enable', {});
      await commands(signal)('Accessibility.enable', {});
      return {};
    }
    if (action === 'snapshot') return snapshot(signal);
    if (action === 'wait')
      return waitForPageText(port, command.text as string, command.timeout as number, signal);
    const before = await port.read(signal);
    const send = commands(signal, before.navigation);
    let linkUrl: string | undefined;
    if (action === 'press') {
      const result = await pressKey(send, String(command.key), async (error) => {
        if (
          !(error instanceof BrowserTransportError) ||
          error.dispatched ||
          error.message !== 'browser_page_observation_changed'
        )
          return false;
        signal.throwIfAborted();
        const current = await port.read(signal);
        signal.throwIfAborted();
        return current.navigation > before.navigation && sameWebOrigin(before.url, current.url);
      });
      if (result.keyReleaseSkipped) {
        // The confirmed keyDown may already have submitted or navigated. The
        // old keyUp never dispatched; do not redirect or replay either event.
        document.clear();
        return result;
      }
    } else if (action === 'scroll') {
      const direction = String(command.direction);
      const amount = Number(command.amount);
      if (
        !['left', 'right', 'up', 'down'].includes(direction) ||
        !Number.isInteger(amount) ||
        amount <= 0 ||
        amount > 2000
      )
        denied('browser_control_arguments_invalid');
      const deltaX = direction === 'left' ? -amount : direction === 'right' ? amount : 0;
      const deltaY = direction === 'up' ? -amount : direction === 'down' ? amount : 0;
      const point = await scrollPoint(send, deltaX !== 0);
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX, deltaY });
    } else if (action === 'reload' || action === 'back' || action === 'forward')
      return history(action, before, signal);
    else if (
      ['click', 'hover', 'fill', 'check', 'uncheck', 'select', 'setvalue'].includes(String(action))
    ) {
      const node = document.target(command.selector, before.navigation);
      const input = await operateElement(send, node, command);
      if (!input.sent) {
        document.clear();
        return { inputDispatched: false };
      }
      if (
        input.linkUrl &&
        input.linkUrl !== before.url &&
        input.linkUrl.length <= 8192 &&
        sameWebOrigin(before.url, input.linkUrl)
      )
        linkUrl = input.linkUrl;
    } else denied('browser_api_unavailable');
    document.clear();
    if ((action === 'click' || action === 'press') && !before.popupBlocked) {
      // A notification is advisory only. Failure to read it after a confirmed
      // input cannot turn that input into a retryable action.
      const after = await port.read(signal).catch(() => undefined);
      if (after?.navigation === before.navigation && after.popupBlocked)
        return { popupBlocked: true };
      if (linkUrl) {
        // Matching destination is not proof of a business effect; this is only
        // the observed page immediately after the acknowledged mouse events.
        if (!after || signal.aborted || after.popupBlocked)
          return { linkNavigation: { status: 'unavailable' } };
        const changed = before.navigation !== after.navigation || before.url !== after.url;
        return {
          linkNavigation: {
            status: changed ? 'changed' : 'unchanged',
            ...(sameWebOrigin(before.url, after.url)
              ? { destination: linkUrl, observedUrl: after.url }
              : {}),
          },
        };
      }
    }
    return {};
  }
  return {
    ready: Promise.resolve(),
    completion: completion.promise,
    async request(command, signal) {
      const data = await perform(command, linked(signal));
      return { success: true, data };
    },
    async capture() {
      // This backend supports only the on-demand scripted path. User previews
      // come from the existing Main capture pipeline, never the formal PNG.
      return denied('browser_frame_unavailable');
    },
    capturePng(signal) {
      return capturePng(linked(signal));
    },
    async close() {
      stop.abort();
      document.clear();
      completion.resolve({ confirmed: true });
      return completion.promise;
    },
    async dispose() {
      await this.close();
    },
  };
}
