import { ClientError, estimateSnapshotBytes, type Message } from '@kite-ai/client';
import { rememberDesktopMarkdownParse } from '@kite-ai/ui/desktop';
import type {
  AgentPresentationInput,
  AgentPresentationReply,
} from './native-history-preparation-worker';
import { rememberDesktopHistoryMessages } from './native-presentation';
import { nativeReadDeadline } from './native-read-deadline';
import {
  NativeAgentReadWorkers,
  type NativeReadWorkerScope,
  nativeReadWorkerQueuedBytes,
} from './native-read-worker';

const presentation = new NativeAgentReadWorkers<AgentPresentationInput, AgentPresentationReply>(
  () =>
    new Worker(new URL('./native-history-preparation-worker.ts', import.meta.url), {
      type: 'module',
      name: 'kite-agent-presentation',
    }),
);

export function warmNativeHistoryWorker(scope: NativeReadWorkerScope) {
  if (typeof Worker !== 'undefined') presentation.warm(scope);
}

function isRetryableWorkerFailure(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' ||
      (error instanceof ClientError &&
        (error.code === 'native_read_worker_unavailable' ||
          error.code === 'native_read_worker_busy')))
  );
}

export async function prepareAgentMarkdown(
  scope: NativeReadWorkerScope,
  text: string,
  signal: AbortSignal,
) {
  const delays = [60, 180, 540];
  let result: AgentPresentationReply;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      result = await presentation.run(scope, { kind: 'markdown', text }, signal, 1500, {
        bytes: text.length * 2,
      });
      break;
    } catch (error) {
      const delay = delays[attempt];
      if (delay === undefined || signal.aborted || !isRetryableWorkerFailure(error)) throw error;
      const next = AbortSignal.any([signal, AbortSignal.timeout(delay)]);
      if (!next.aborted)
        await new Promise<void>((resolve) =>
          next.addEventListener('abort', () => resolve(), { once: true }),
        );
    }
  }
  signal.throwIfAborted();
  if (
    result.text !== text ||
    result.tree?.type !== 'root' ||
    !('children' in result.tree) ||
    !Array.isArray(result.tree.children)
  )
    throw new ClientError('native_markdown_identity_mismatch');
  return result.tree;
}

/** Transfer one bounded page. Optional projection must never make verified history unreadable. */
export async function prepareNativeHistoryPage(
  scope: NativeReadWorkerScope,
  messages: readonly Message[],
  signal: AbortSignal,
) {
  if (typeof Worker === 'undefined' || signal.aborted || !messages.length) return false;
  try {
    const { result } = await presentation.run(scope, { kind: 'history', messages }, signal, 1500, {
      bytes: estimateSnapshotBytes(messages, nativeReadWorkerQueuedBytes),
    });
    if (signal.aborted || !result) return false;
    rememberDesktopHistoryMessages(messages, result.rows);
    for (const { index, tree } of result.markdown) {
      const message = messages[index];
      if (message) rememberDesktopMarkdownParse(message.content, tree);
    }
    return true;
  } catch {
    // The renderer can use the original verified messages.
    return false;
  }
}

/** Give the already-running worker a brief head start before rendering a substantial opening. */
export function prepareNativeHistoryOpening(
  scope: NativeReadWorkerScope,
  messages: readonly Message[],
  signal: AbortSignal,
  waitForMarkdown = true,
) {
  const work = prepareNativeHistoryPage(scope, messages, signal);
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
