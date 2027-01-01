import { setTimeout as delay } from 'node:timers/promises';
import {
  BrowserTransportError,
  type BrowserWaitCondition,
  browserWaitMaximumMs,
  matchesBrowserLocator,
  verificationPrompt,
} from '@kite-ai/agent/browser';
import { AccessibleDocument, type DocumentState } from './accessibility';
import { checkElementPresence } from './element-presence';
import { denied, inputContext, type SendCommand } from './inputs';
import { inspectElement } from './inspect';
import type { OwnedDocumentPort } from './page-driver';

type Condition = BrowserWaitCondition | { kind: 'text'; text: string };
type Observation = ReturnType<AccessibleDocument['observe']>;

function validate(condition: Condition, timeout: number) {
  const bounded = (value: unknown, max: number) =>
    typeof value === 'string' && value.length > 0 && value.length <= max;
  const duration = (n: number) => Number.isInteger(n) && n > 0 && n <= browserWaitMaximumMs;
  const only = (value: object, keys: string[]) =>
    Object.keys(value).every((key) => keys.includes(key));
  if (!condition || !duration(timeout)) denied('browser_control_arguments_invalid');
  switch (condition.kind) {
    case 'url':
      if (only(condition, ['kind', 'url']) && bounded(condition.url, 8192)) return;
      break;
    case 'load':
      if (
        only(condition, ['kind', 'state']) &&
        ['load', 'domcontentloaded', 'networkidle'].includes(condition.state)
      )
        return;
      break;
    case 'delay':
      if (only(condition, ['kind', 'ms']) && duration(condition.ms)) return;
      break;
    case 'text':
      if (only(condition, ['kind', 'text']) && bounded(condition.text, 1024)) return;
      break;
    case 'element': {
      const l = condition.locator;
      if (
        !only(condition, ['kind', 'state', 'locator']) ||
        !['visible', 'hidden', 'attached', 'detached'].includes(condition.state) ||
        !l ||
        (l.exact !== undefined &&
          (typeof l.exact !== 'boolean' ||
            (l.kind !== undefined && !['label', 'text'].includes(l.kind)) ||
            (!l.kind && !l.name))) ||
        (l.index !== undefined && (!Number.isInteger(l.index) || l.index < -1 || l.index > 199))
      )
        break;
      if (
        only(l, ['role', 'name', 'index', 'exact']) &&
        bounded(l.role, 128) &&
        (l.name === undefined || bounded(l.name, 1000))
      )
        return;
      if (
        only(l, ['kind', 'value', 'index', 'exact']) &&
        typeof l.kind === 'string' &&
        ['label', 'text', 'placeholder', 'title', 'alt', 'data-testid'].includes(l.kind) &&
        bounded(l.value, 1000)
      )
        return;
      break;
    }
  }
  denied('browser_control_arguments_invalid');
}

// Only '*' is special. Consume literal segments in order, preserving both anchors.
function urlMatches(url: string, pattern: string) {
  const parts = pattern.split('*');
  if (parts.length === 1) return url === pattern;
  const first = parts.shift()!;
  const last = parts.pop()!;
  if (!url.startsWith(first) || !url.endsWith(last)) return false;
  let offset = first.length;
  for (const part of parts) {
    if (!part) continue;
    const start = url.indexOf(part, offset);
    if (start < 0) return false;
    offset = start + part.length;
  }
  return offset <= url.length - last.length;
}

const loadState = `function (state) {
  const entry=performance.getEntriesByType('navigation')[0];
  if(!entry)return null;
  return state==='load' ? entry.loadEventEnd>0 : entry.domContentLoadedEventEnd>0;
}`;

async function matches(
  condition: Condition,
  document: AccessibleDocument,
  data: Observation,
  navigation: number,
  send: SendCommand,
  elapsed: number,
) {
  switch (condition.kind) {
    case 'delay':
      return elapsed >= condition.ms;
    case 'url':
      return urlMatches(data.origin, condition.url);
    case 'text':
      return document.hasText(condition.text);
    case 'load': {
      const answer = (await send('Runtime.callFunctionOn', {
        executionContextId: await inputContext(send),
        functionDeclaration: loadState,
        arguments: [{ value: condition.state }],
        returnByValue: true,
      })) as { exceptionDetails?: unknown; result?: { value?: unknown } };
      if (answer?.exceptionDetails || typeof answer?.result?.value !== 'boolean')
        denied('browser_page_document_not_ready');
      return answer.result.value;
    }
    case 'element': {
      const refs = Object.entries(data.refs);
      if (data.truncated || data.snapshot.length > 65536 || refs.length > 200)
        denied('browser_locator_incomplete');
      const choices = refs.filter(([, node]) => matchesBrowserLocator(node, condition.locator));
      const index = condition.locator.index;
      if (index === undefined && choices.length > 1) denied('browser_locator_ambiguous');
      const match = choices.at(index ?? 0);
      if (!match) return checkElementPresence(send, condition);
      if (condition.state === 'attached' || condition.state === 'detached')
        return condition.state === 'attached';
      const node = document.readTarget(`@${match[0]}`, navigation);
      const visible = await inspectElement(send, node, 'isVisible');
      if (typeof visible !== 'boolean') denied('browser_element_unavailable');
      return visible === (condition.state === 'visible');
    }
  }
}

function moved(a: DocumentState, b: DocumentState) {
  return a.navigation !== b.navigation || a.url !== b.url;
}

export async function waitForCondition(
  port: OwnedDocumentPort,
  condition: Condition,
  timeoutMs: number,
  signal: AbortSignal,
) {
  validate(condition, timeoutMs);
  signal.throwIfAborted();
  const networkIdle = condition.kind === 'load' && condition.state === 'networkidle';
  if (networkIdle && !port.idle) denied('browser_api_unavailable');
  const document = new AccessibleDocument();
  const follow = condition.kind === 'url' || condition.kind === 'load';
  const started = performance.now();
  const deadline =
    started + (condition.kind === 'delay' ? Math.min(condition.ms, timeoutMs) : timeoutMs);
  let pinned = await port.read(signal);
  // The host also publishes an active watch to the task card. A satisfied
  // URL, load or locator check is not a wait. Keep explicit text waits live.
  let unwatch = condition.kind === 'text' ? port.watch?.(pinned.navigation) : undefined;
  const repin = (next: DocumentState) => {
    if (next.navigation < pinned.navigation) denied('browser_page_observation_changed');
    if (unwatch) {
      unwatch();
      unwatch = undefined;
      unwatch = port.watch?.(next.navigation);
    }
    pinned = next;
    document.clear();
  };
  let changed = Promise.withResolvers<void>();
  const notify = () => changed.resolve();
  port.changes?.addEventListener('change', notify);
  try {
    for (;;) {
      signal.throwIfAborted();
      if (follow) {
        const latest = await port.read(signal);
        if (moved(pinned, latest)) repin(latest);
      }
      const start = performance.now();
      const send: SendCommand = (method, params) => {
        signal.throwIfAborted();
        return port.send(method, params, signal, pinned.navigation);
      };
      try {
        const raw = await send('Accessibility.getFullAXTree', {});
        const current = await port.read(signal);
        signal.throwIfAborted();
        if (moved(pinned, current)) denied('browser_page_observation_changed');
        const data = document.observe(raw, current);
        if (verificationPrompt(data.snapshot, data.title)) return data;
        // Only Main can attest to an uninterrupted interval without requests.
        // AX updates merely wake a check and never constitute network evidence.
        const hit = networkIdle
          ? await port.idle!(current.navigation, signal)
          : await matches(
              condition,
              document,
              data,
              current.navigation,
              send,
              performance.now() - started,
            );
        if (
          (condition.kind === 'load' || condition.kind === 'element') &&
          moved(current, await port.read(signal))
        )
          denied('browser_page_observation_changed');
        signal.throwIfAborted();
        if (hit && (condition.kind !== 'delay' || condition.ms <= timeoutMs)) return data;
        if (performance.now() >= deadline) return { ...data, waitExpired: true };
        if (!networkIdle && !unwatch && port.watch) {
          // A change between the first read and subscription may have no
          // notification. Recheck once with the listener and host watch armed.
          changed = Promise.withResolvers<void>();
          unwatch = port.watch(pinned.navigation);
          continue;
        }
      } catch (error) {
        signal.throwIfAborted();
        if (
          !follow ||
          !(error instanceof BrowserTransportError) ||
          !['browser_page_observation_changed', 'browser_page_read_stale'].includes(error.message)
        )
          throw error;
        const next = await port.read(signal);
        if (!moved(pinned, next) || next.navigation < pinned.navigation) throw error;
        if (start >= deadline) throw error;
        repin(next);
        notify();
      }
      // Arm before the observation so an AX event during a read is not lost.
      const timer = setTimeout(
        notify,
        Math.max(0, Math.min(networkIdle ? 250 : 2000, deadline - performance.now())),
      );
      signal.addEventListener('abort', notify, { once: true });
      try {
        signal.throwIfAborted();
        await changed.promise;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', notify);
      }
      signal.throwIfAborted();
      const throttle = Math.min(start + 250, deadline) - performance.now();
      if (throttle > 0) await delay(throttle, undefined, { signal });
      changed = Promise.withResolvers<void>();
    }
  } finally {
    port.changes?.removeEventListener('change', notify);
    unwatch?.();
  }
}
