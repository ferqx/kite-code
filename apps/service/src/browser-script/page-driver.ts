import { setTimeout as delay } from 'node:timers/promises';
import type { NativeBrowserTransport } from '@kite-ai/agent/browser';
import type { Json } from '@kite-ai/agent/extensions';
import { AccessibleDocument, type DocumentState } from './accessibility';
import { denied, operateElement, pressKey, type SendCommand } from './inputs';

/** An internal port for one exact Main-owned document. Never serialized to the worker. */
export interface OwnedDocumentPort {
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
    const before = await port.read(signal);
    const result = await commands(signal, before.navigation)('Accessibility.getFullAXTree', {});
    unchanged(before, await port.read(signal));
    return document.observe(result, before);
  }
  async function waitForText(text: string, timeout: number, signal: AbortSignal) {
    if (!text || !Number.isInteger(timeout) || timeout < 1 || timeout > 10000)
      denied('browser_control_arguments_invalid');
    const timer = AbortSignal.timeout(timeout);
    const watching = AbortSignal.any([signal, timer]);
    try {
      for (;;) {
        const data = await snapshot(watching);
        if (document.hasText(text)) return data;
        await delay(100, undefined, { signal: watching });
      }
    } catch (error) {
      signal.throwIfAborted();
      if (timer.aborted) denied('browser_wait_failed');
      throw error;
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
      return waitForText(String(command.text), Number(command.timeout), signal);
    const before = await port.read(signal);
    const send = commands(signal, before.navigation);
    if (action === 'press') await pressKey(send, String(command.key));
    else if (action === 'scroll') {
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
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 1, y: 1, deltaX, deltaY });
    } else if (action === 'reload') await send('Page.reload', {});
    else if (
      ['click', 'hover', 'fill', 'check', 'uncheck', 'select', 'setvalue'].includes(String(action))
    ) {
      const node = document.target(command.selector, before.navigation);
      await operateElement(send, node, command);
    } else denied('browser_api_unavailable');
    document.clear();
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
