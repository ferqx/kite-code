import { setTimeout as delay } from 'node:timers/promises';
import type { Json } from '../extensions';

import {
  check,
  currentControl,
  exactKeys,
  propertyReceipt,
  record,
  type View,
} from './windows-computer-controls';

export type WindowsOwner = { pid: Json | undefined; instance: Json | undefined };

// Match native wait --text --count at node granularity. Never place the
// search string on a command line or expose a node's private fields.
function searchText(value: string) {
  return value
    .normalize('NFD')
    .replaceAll(
      /[\p{Bidi_Control}\u00ad\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/gu,
      '',
    )
    .toLowerCase()
    .trim()
    .replaceAll(/\s+/gu, ' ');
}
export type CountText = (field: string) => boolean;

export async function waitForWindowsText(
  args: Record<string, Json>,
  signal: AbortSignal,
  observe: (
    windowId: string,
    deadline: number,
    match?: CountText,
  ) => Promise<{ view: Json; owner: WindowsOwner | undefined }>,
  initial?: WindowsOwner,
): Promise<Json> {
  const { windowId, text, count, timeoutMs = 5000 } = args;
  if (
    Object.keys(args).some((key) => !['windowId', 'text', 'timeoutMs', 'count'].includes(key)) ||
    (count !== undefined &&
      (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0)) ||
    typeof windowId !== 'string' ||
    !/^w-\d+$/.test(windowId) ||
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 512 ||
    typeof timeoutMs !== 'number' ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 15000
  )
    throw Error('invalid_computer_arguments');
  const deadline = performance.now() + timeoutMs;
  const needle = searchText(text);
  check(count === undefined || needle.length > 0);
  const match =
    count === undefined ? undefined : (field: string) => searchText(field).includes(needle);
  let expected = initial;
  for (;;) {
    signal.throwIfAborted();
    if (performance.now() >= deadline) throw Error('computer_wait_timeout');
    const { view, owner } = await observe(windowId, deadline, match);
    signal.throwIfAborted();
    if (performance.now() >= deadline) throw Error('computer_wait_timeout');
    if (
      !owner ||
      typeof owner.instance !== 'string' ||
      !owner.instance ||
      typeof owner.pid !== 'number' ||
      !Number.isSafeInteger(owner.pid) ||
      owner.pid <= 0 ||
      !view ||
      typeof view !== 'object' ||
      Array.isArray(view) ||
      view.window !== windowId ||
      !Array.isArray(view.text)
    )
      throw Error('computer_target_unavailable');
    expected ??= owner;
    if (owner.instance !== expected.instance || owner.pid !== expected.pid)
      throw Error('computer_target_unavailable');
    if (count !== undefined) {
      check(
        view.complete === true &&
          typeof view.count === 'number' &&
          Number.isSafeInteger(view.count) &&
          view.count >= 0,
        'computer_snapshot_incomplete',
      );
      if (view.count === count) return view;
    } else if (view.text.some((line) => typeof line === 'string' && line.includes(text)))
      return view;
    await delay(Math.min(250, Math.max(1, deadline - performance.now())), undefined, { signal });
  }
}

type Args = Record<string, Json>;
type Run = (command: string, argv: string[]) => Promise<Json>;
export async function waitForWindowsCondition(
  args: Args,
  signal: AbortSignal,
  view: View | undefined,
  resolveRef: (token: Json | undefined) => string,
  run: Run,
  observe: (method: string, args: Args) => Promise<Json>,
  setDeadline: (deadline: number) => void,
  sameInstance?: (anchor: string, candidate: string) => boolean,
): Promise<Json> {
  const {
    timeoutMs = 5000,
    element,
    predicate,
    action,
    windowId,
    menu,
    surface,
    window,
    event,
    ms,
  } = args;
  check(
    typeof timeoutMs === 'number' &&
      Number.isInteger(timeoutMs) &&
      timeoutMs >= 1 &&
      timeoutMs <= 15000,
  );
  if (ms !== undefined) {
    exactKeys(args, ['ms']);
    check(typeof ms === 'number' && Number.isInteger(ms) && ms >= 1 && ms <= 15000);
    await delay(ms, undefined, { signal });
    return { waitedMs: ms };
  }
  const deadline = performance.now() + timeoutMs;
  setDeadline(deadline);
  function remaining() {
    signal.throwIfAborted();
    const budget = Math.ceil(deadline - performance.now());
    check(budget > 0, 'computer_wait_timeout');
    return budget;
  }
  async function pause() {
    await delay(Math.min(200, remaining()), undefined, { signal });
  }
  if (element !== undefined) {
    const control = currentControl(view, element);
    const ref = resolveRef(element);
    if (predicate === 'value') {
      exactKeys(args, ['element', 'predicate', 'value', 'timeoutMs']);
      check(typeof args.value === 'string' && args.value.length <= 8192);
      // Compare in the host so the expected text never enters a process command line.
      for (;;) {
        const data = await run('get', [
          ref,
          '--property',
          'value',
          '--timeout-ms',
          String(remaining()),
        ]);
        const result = record(propertyReceipt('get', ref, 'value', data));
        remaining();
        if (result.value === args.value) return { found: true, predicate };
        await pause();
      }
    }
    check(
      typeof predicate === 'string' &&
        ['exists', 'visible', 'enabled', 'actionable'].includes(predicate),
    );
    const argv = ['--element', ref, '--predicate', predicate];
    if (predicate === 'actionable') {
      exactKeys(args, ['element', 'predicate', 'action', 'timeoutMs']);
      check(
        typeof action === 'string' &&
          ['click', 'setValue', 'type'].includes(action) &&
          control.actions.includes(action),
      );
      argv.push('--action', action === 'setValue' ? 'set-value' : action);
    } else exactKeys(args, ['element', 'predicate', 'timeoutMs']);
    const answer = record(await run('wait', [...argv, '--timeout', String(remaining())]));
    remaining();
    check(
      answer.found === true &&
        answer.ref === ref &&
        answer.predicate === predicate &&
        record(answer.observed)[predicate] === true,
      'computer_target_unavailable',
    );
    return { found: true, predicate, ...(typeof action === 'string' ? { action } : {}) };
  }
  const surfaceEvent = event === 'surface-appeared' || event === 'surface-dismissed';
  if (window !== undefined || (event !== undefined && !surfaceEvent)) {
    if (window !== undefined) {
      exactKeys(args, ['window', 'timeoutMs']);
      check(typeof window === 'string' && window.trim() && window.length <= 512);
    } else {
      exactKeys(args, ['event', 'windowId', 'timeoutMs']);
      check(
        (event === 'window-closed' || event === 'focus-changed' || event === 'window-opened') &&
          typeof windowId === 'string' &&
          view?.window === windowId,
      );
    }
    let initialFocus: boolean | undefined;
    let initialWindows: Set<string> | undefined;
    for (;;) {
      const { windows } = record(await observe('listWindows', {}));
      check(Array.isArray(windows));
      remaining();
      if (event === 'window-closed') {
        if (!windows.some((item) => record(item).id === windowId)) return { found: true, event };
      } else if (event === 'window-opened') {
        check(
          typeof windowId === 'string' &&
            sameInstance &&
            windows.some((w) => record(w).id === windowId),
          'computer_target_unavailable',
        );
        const candidates = windows.filter((w) => {
          const { id } = record(w);
          return typeof id === 'string' && sameInstance(windowId, id);
        });
        initialWindows ??= new Set(candidates.map((w) => String(record(w).id)));
        const opened = candidates.filter((w) => !initialWindows!.has(String(record(w).id)));
        if (opened.length) return { found: true, event, windows: opened };
      } else if (event === 'focus-changed') {
        const selected = windows.filter((item) => record(item).id === windowId);
        check(selected.length === 1, 'computer_target_unavailable');
        const { focused } = record(selected[0]);
        check(typeof focused === 'boolean', 'computer_snapshot_incomplete');
        initialFocus ??= focused;
        if (focused !== initialFocus) return { found: true, event, focused };
      } else {
        const matches = windows.filter((item) => record(item).title === window);
        check(matches.length < 2, 'computer_target_unavailable');
        if (matches.length) return { found: true, window: matches[0]! };
      }
      await pause();
    }
  }
  check(typeof windowId === 'string');
  if (menu !== undefined) {
    exactKeys(args, ['windowId', 'menu', 'timeoutMs']);
    check(menu === 'open' || menu === 'closed');
  } else {
    exactKeys(args, ['windowId', 'surface', 'timeoutMs', ...(surfaceEvent ? ['event'] : [])]);
    if (surfaceEvent) check(view?.window === windowId, 'computer_target_unavailable');
    check(typeof surface === 'string' && ['menu', 'sheet', 'popover'].includes(surface));
  }
  let previousPresence: boolean | undefined;
  for (;;) {
    const { surfaces } = record(await observe('listSurfaces', { windowId }));
    check(Array.isArray(surfaces));
    check(
      surfaces.some((item) => record(item).id === windowId && record(item).type === 'window'),
      'computer_snapshot_incomplete',
    );
    remaining();
    const kind = menu === undefined ? surface : 'menu';
    const candidates = surfaces.filter((item) => record(item).type === kind);
    const matches = candidates.filter((item) => record(item).id === windowId);
    if (!matches.length && candidates.length) throw Error('computer_target_unavailable');
    if (menu === 'closed' || surfaceEvent) {
      check(
        !surfaces.some((item) => {
          const unknown = record(item).unclassified;
          return Array.isArray(unknown) && unknown.includes(kind!);
        }),
        'computer_snapshot_incomplete',
      );
      if (surfaceEvent) {
        const present = matches.length > 0;
        if (
          previousPresence !== undefined &&
          previousPresence !== present &&
          present === (event === 'surface-appeared')
        )
          return { found: true, event, surface: kind!, surfaces: matches };
        previousPresence = present;
      } else if (!matches.length) return { found: true, menu: 'closed' };
    } else if (matches.length) return { found: true, surfaces: matches };
    await pause();
  }
}
