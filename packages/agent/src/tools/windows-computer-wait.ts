import { setTimeout as delay } from 'node:timers/promises';
import type { Json } from '../extensions';

export type WindowsOwner = { pid: Json | undefined; instance: Json | undefined };

export async function waitForWindowsText(
  args: Record<string, Json>,
  signal: AbortSignal,
  observe: (
    windowId: string,
    deadline: number,
  ) => Promise<{ view: Json; owner: WindowsOwner | undefined }>,
  initial?: WindowsOwner,
): Promise<Json> {
  const { windowId, text, timeoutMs = 5000 } = args;
  if (
    Object.keys(args).some((key) => !['windowId', 'text', 'timeoutMs'].includes(key)) ||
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
  let expected = initial;
  for (;;) {
    signal.throwIfAborted();
    if (performance.now() >= deadline) throw Error('computer_wait_timeout');
    const { view, owner } = await observe(windowId, deadline);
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
    if (view.text.some((line) => typeof line === 'string' && line.includes(text))) return view;
    await delay(Math.min(250, Math.max(1, deadline - performance.now())), undefined, { signal });
  }
}
