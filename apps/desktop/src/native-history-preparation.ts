import type { Message } from '@kite-ai/client';
import { rememberDesktopMarkdownParse } from '@kite-ai/ui/desktop';
import type { PreparedHistory } from './native-history-preparation-worker';
import { rememberDesktopHistoryMessages } from './native-presentation';
import { nativeReadDeadline } from './native-read-deadline';

let worker: Worker | undefined;
let requestId = 0;
const pending = new Map<number, (result?: PreparedHistory) => void>();

function historyWorker() {
  if (worker) return worker;
  const current = new Worker(new URL('./native-history-preparation-worker.ts', import.meta.url), {
    type: 'module',
  });
  current.onmessage = (event: MessageEvent<{ id: number; result?: PreparedHistory }>) => {
    pending.get(event.data.id)?.(event.data.result);
  };
  current.onerror = () => {
    current.terminate();
    if (worker === current) worker = undefined;
    for (const finish of pending.values()) finish();
  };
  worker = current;
  return current;
}

export function warmNativeHistoryWorker() {
  if (typeof Worker === 'undefined') return;
  try {
    historyWorker();
  } catch {
    // Preparation remains optional when the Worker cannot be started.
  }
}

/** Transfer only a bounded page to the Worker. Failure leaves the normal renderer available. */
export function prepareNativeHistoryPage(messages: readonly Message[], signal: AbortSignal) {
  if (typeof Worker === 'undefined' || signal.aborted || !messages.length || pending.size >= 2)
    return Promise.resolve();
  return new Promise<void>((resolve) => {
    let current: Worker;
    try {
      current = historyWorker();
    } catch {
      resolve();
      return;
    }
    const id = ++requestId;
    const finish = (result?: PreparedHistory) => {
      clearTimeout(deadline);
      pending.delete(id);
      signal.removeEventListener('abort', abort);
      if (!signal.aborted && result) {
        rememberDesktopHistoryMessages(messages, result.rows);
        for (const { index, tree } of result.markdown) {
          const message = messages[index];
          if (message) rememberDesktopMarkdownParse(message.content, tree);
        }
      }
      resolve();
    };
    const abort = () => finish();
    const deadline = setTimeout(abort, 1500);
    pending.set(id, finish);
    signal.addEventListener('abort', abort, { once: true });
    try {
      current.postMessage({ id, messages });
    } catch {
      finish();
    }
  });
}

/** Give the already-running worker a brief head start before rendering a substantial opening. */
export function prepareNativeHistoryOpening(
  messages: readonly Message[],
  signal: AbortSignal,
  waitForMarkdown = true,
) {
  const work = prepareNativeHistoryPage(messages, signal);
  if (
    waitForMarkdown &&
    messages.some(
      (message) =>
        !message.deferredText &&
        (message.role === 'assistant' || message.role === 'user') &&
        message.content.length >= 1024 &&
        message.content.length <= 65_536,
    )
  )
    return nativeReadDeadline(work, 48).catch(() => {});
  return undefined;
}
