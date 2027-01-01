import { setTimeout as delay } from 'node:timers/promises';
import {
  BrowserTransportError,
  type BrowserWaitCondition,
  type NativeBrowserTransport,
} from '@kite-ai/agent/browser';
import type { Json } from '@kite-ai/agent/extensions';
import { AccessibleDocument, type DocumentState } from './accessibility';
import { highlightElement, scrollContainer } from './element-viewport';
import { createFrameReader } from './frame-observation';
import {
  denied,
  inputContext,
  operateElement,
  pressKey,
  type SendCommand,
  scrollPoint,
} from './inputs';
import { inspectElement, locateElements } from './inspect';
import { keyboardInput } from './keyboard-input';
import { createPageDownloads } from './page-downloads';
import { pageEvidence } from './page-evidence';
import { type EvidenceRequest, pageOutput } from './page-outputs';
import { waitForCondition } from './wait-condition';

/** An internal port for one exact Main-owned document. Never serialized to the worker. */
export interface OwnedDocumentPort {
  idle?(navigation: number, signal: AbortSignal): Promise<boolean>;
  evidence?(operation: EvidenceRequest, signal: AbortSignal): Promise<Json>;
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
export function waitForPageText(
  port: OwnedDocumentPort,
  text: string,
  timeout: number,
  signal: AbortSignal,
) {
  return waitForCondition(port, { kind: 'text', text }, timeout, signal);
}

export function createPageDriver(port: OwnedDocumentPort): NativeBrowserTransport {
  const document = new AccessibleDocument();
  const readFrame = createFrameReader(port);
  // Only the last acknowledged fill on this lease can be checked. The guest
  // cannot supply an expected string to probe for an existing value.
  const edits = new Map<number, Json>();
  let editGeneration: number | undefined;
  function remember(id: number, value: Json) {
    if (edits.size >= 32 && !edits.has(id)) edits.delete(edits.keys().next().value!);
    edits.set(id, value);
  }
  const stop = new AbortController();
  const downloads = createPageDownloads(port, stop.signal);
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
      const view = document.observe(result, before);
      if (view.truncated || !/^\s*- iframe\b/im.test(view.snapshot)) return view;
      const frames = await readFrame.discover(before, signal);
      unchanged(before, await port.read(signal));
      signal.throwIfAborted();
      return frames.length ? { ...view, frames } : view;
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
    if (action === 'frameRead' || action === 'frameInput') {
      const commandData = command.command;
      if (
        !commandData ||
        typeof commandData !== 'object' ||
        Array.isArray(commandData) ||
        typeof command.token !== 'string' ||
        typeof commandData.action !== 'string' ||
        !(
          action === 'frameRead'
            ? [
                'count',
                'getText',
                'getValue',
                'getAttribute',
                'isEnabled',
                'isVisible',
                'isChecked',
                'getBox',
                'getStyles',
              ]
            : ['fill', 'type', 'click', 'select', 'check', 'uncheck']
        ).includes(commandData.action)
      )
        denied('browser_control_arguments_invalid');
      document.clear();
      return readFrame.action(command.token, command.locator!, commandData, signal);
    }
    if (action === 'frame') {
      document.clear();
      return { value: await readFrame(command.target!, signal) };
    }
    if (action === 'a11y') {
      const options = command.options;
      if (
        options &&
        typeof options === 'object' &&
        !Array.isArray(options) &&
        Object.hasOwn(options, 'frameToken')
      ) {
        const { frameToken, ...audit } = options;
        if (typeof frameToken !== 'string') denied('browser_control_arguments_invalid');
        return { value: await readFrame.audit(frameToken, audit, signal) };
      }
      return { value: await pageEvidence(port, 'a11y', signal, command.options) };
    }
    if (action === 'waitFor')
      return waitForCondition(
        port,
        command.condition as BrowserWaitCondition,
        command.timeout as number,
        signal,
      );
    if (action === 'wait')
      return waitForPageText(port, command.text as string, command.timeout as number, signal);
    const before = await port.read(signal);
    const send = commands(signal, before.navigation);
    if (action === 'highlight') {
      await highlightElement(
        send,
        document.readTarget(command.selector, before.navigation),
        command.durationMs,
        signal,
        (method, params) => port.send(method, params, AbortSignal.timeout(1000), before.navigation),
      );
      unchanged(before, await port.read(signal));
      signal.throwIfAborted();
      return { value: true };
    }
    if (action === 'inspect' || action === 'locate') {
      const node =
        action === 'inspect' ? document.readTarget(command.selector, before.navigation) : undefined;
      const expected =
        node && editGeneration === before.navigation ? edits.get(node.backendNodeId) : undefined;
      if (command.property === 'getValue' && node && expected === undefined)
        return { value: { verified: false } };
      const value = node
        ? await inspectElement(
            send,
            node,
            String(command.property),
            typeof command.attribute === 'string' ? command.attribute : undefined,
            command.property === 'getValue' ? expected : undefined,
          )
        : await locateElements(send, document, before.navigation, command.attribute, command.value);
      unchanged(before, await port.read(signal));
      signal.throwIfAborted();
      return { value };
    }
    if (action === 'webMcpList')
      return pageOutput(
        port,
        before,
        { op: 'pageWebMcp', expectedNavigation: before.navigation },
        signal,
      );
    if (action === 'pageImage') {
      const { kind, format = 'png', quality, navigation } = command;
      if (kind === 'element') {
        if (format !== 'png' || quality !== undefined || navigation !== before.navigation)
          denied('browser_control_arguments_invalid');
        const node = document.readTarget(command.selector, before.navigation);
        const clip = await inspectElement(send, node, 'captureBox');
        const result = await pageOutput(
          port,
          before,
          {
            op: 'pageImage',
            kind: 'viewport',
            format: 'png',
            expectedNavigation: before.navigation,
          },
          signal,
        );
        const after = await inspectElement(send, node, 'captureBox');
        unchanged(before, await port.read(signal));
        signal.throwIfAborted();
        if (
          JSON.stringify(clip) !== JSON.stringify(after) ||
          !result ||
          typeof result !== 'object' ||
          Array.isArray(result) ||
          !result.value ||
          typeof result.value !== 'object' ||
          Array.isArray(result.value)
        )
          denied('browser_page_observation_changed');
        return { value: { ...result.value, clip } };
      }
      if (
        (kind !== 'annotated' && kind !== 'full' && kind !== 'viewport') ||
        (format !== 'png' && format !== 'jpeg') ||
        (quality !== undefined &&
          (format !== 'jpeg' ||
            typeof quality !== 'number' ||
            !Number.isInteger(quality) ||
            quality < 1 ||
            quality > 100)) ||
        navigation !== before.navigation
      )
        denied('browser_control_arguments_invalid');
      return pageOutput(
        port,
        before,
        {
          op: 'pageImage',
          expectedNavigation: navigation,
          kind,
          format,
          ...(quality !== undefined ? { quality } : {}),
        },
        signal,
      );
    }
    if (action === 'waitForDownload') {
      if (typeof command.downloadId !== 'string' || typeof command.timeoutMs !== 'number')
        denied('browser_control_arguments_invalid');
      return downloads.wait(before, command.downloadId, command.timeoutMs, signal);
    }
    if (action === 'upload' || action === 'download') {
      const node = document.target(command.selector, before.navigation);
      if (action === 'download') {
        if (node.role !== 'link' || typeof command.timeoutMs !== 'number')
          denied('browser_page_transfer_invalid');
        return downloads.start(before, node.backendNodeId, command.timeoutMs, signal);
      }
      edits.clear();
      document.clear();
      return pageOutput(
        port,
        before,
        {
          op: 'pageTransfer',
          expectedNavigation: before.navigation,
          kind: action,
          backendNodeId: node.backendNodeId,
        },
        signal,
      );
    }
    if (editGeneration !== before.navigation) {
      edits.clear();
      editGeneration = before.navigation;
    }
    let linkUrl: string | undefined;
    if (action === 'keyboard' || action === 'type') {
      const node = document.target(command.selector, before.navigation);
      const prior = edits.get(node.backendNodeId);
      edits.delete(node.backendNodeId);
      document.clear();
      await keyboardInput(send, node, command, signal);
      if (action === 'type' && typeof command.value === 'string') {
        if (command.clear === true) remember(node.backendNodeId, command.value);
        else if (typeof prior === 'string' && prior.length + command.value.length <= 16384)
          remember(node.backendNodeId, prior + command.value);
      }
    } else if (action === 'press') {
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
    } else if (action === 'wheel') {
      const { dx, dy } = command;
      if (
        typeof dx !== 'number' ||
        typeof dy !== 'number' ||
        !Number.isInteger(dx) ||
        !Number.isInteger(dy) ||
        Math.abs(dx) > 2000 ||
        Math.abs(dy) > 2000 ||
        (!dx && !dy)
      )
        denied('browser_control_arguments_invalid');
      const point = await scrollPoint(send, dy === 0);
      await send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        ...point,
        deltaX: dx,
        deltaY: dy,
      });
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
      if (command.selector !== undefined) {
        const container = document.target(command.selector, before.navigation);
        document.clear();
        const sent = await scrollContainer(send, container, deltaX, deltaY);
        return sent ? {} : { inputDispatched: false };
      }
      const point = await scrollPoint(send, deltaX !== 0);
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX, deltaY });
    } else if (action === 'reload' || action === 'back' || action === 'forward')
      return history(action, before, signal);
    else if (
      [
        'click',
        'tap',
        'hover',
        'fill',
        'check',
        'uncheck',
        'select',
        'setvalue',
        'dblclick',
        'focus',
        'scrollintoview',
        'drag',
      ].includes(String(action))
    ) {
      const node = document.target(command.selector, before.navigation);
      const destination =
        action === 'drag' ? document.target(command.target, before.navigation) : undefined;
      if (action === 'tap' || action === 'drag') document.clear();
      if (action === 'fill' || action === 'select') edits.delete(node.backendNodeId);
      const input = await operateElement(send, node, command, destination, {
        signal,
        async cancelTouch() {
          // A request cancellation must not leave the original touch held.
          // Cleanup still requires this lease and the same Main navigation.
          const cleanup = AbortSignal.timeout(1000);
          unchanged(before, await port.read(cleanup));
          await port.send(
            'Input.dispatchTouchEvent',
            { type: 'touchCancel', touchPoints: [] },
            cleanup,
            before.navigation,
          );
        },
      });
      if (action === 'select')
        remember(node.backendNodeId, { values: command.values!, by: command.by ?? 'value' });
      if (action === 'click' && node.optionOwner && node.role === 'option')
        remember(node.optionOwner.backendNodeId, { values: [node.name], by: 'label' });
      if (!input.sent) {
        document.clear();
        return { inputDispatched: false };
      }
      if (action === 'fill' && typeof command.value === 'string') {
        remember(node.backendNodeId, command.value);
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
    if ((action === 'click' || action === 'tap' || action === 'press') && !before.popupBlocked) {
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
      downloads.close();
      readFrame.clear();
      edits.clear();
      document.clear();
      completion.resolve({ confirmed: true });
      return completion.promise;
    },
    async dispose() {
      await this.close();
    },
  };
}
