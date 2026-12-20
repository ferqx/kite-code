import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ScopedBindings } from '../execution';
import type { ToolCall } from '../storage/types';
import { FileMutationBatch } from './file-mutation-batch';

export function fileCallOrder(calls: readonly ToolCall[], bindings: ScopedBindings) {
  const files = bindings.extensions.find((extension) => extension.id === 'builtin.files');
  if (!files) return;
  const root = bindings.executionRoot
    ? fileURLToPath(bindings.executionRoot.effectiveRootUri)
    : undefined;
  const queueKey = bindings.toolBehaviors?.find((behavior) => behavior.fileQueueKey)?.fileQueueKey;
  const tails = new Map<string, Promise<void>>();
  const waits = new Map<string, Promise<void>>();
  const releases = new Map<string, () => void>();
  const mutations = new Set<string>();
  const batch = new FileMutationBatch();
  for (const call of calls) {
    if (call.model?.error || !['files.read', 'files.edit', 'files.write'].includes(call.name))
      continue;
    const definition = bindings.tools.get(call.name);
    if (
      !definition ||
      !files.tools?.some((tool) => tool.id === call.name && tool.version === definition.version)
    )
      continue;
    let key: string;
    try {
      const path = JSON.parse(call.arguments)?.path;
      if (typeof path !== 'string' || !path) continue;
      key = queueKey?.(root, path) ?? (root ? resolve(root, path) : path);
    } catch {
      continue;
    }
    const previous = tails.get(key);
    if (previous) waits.set(call.id, previous);
    const done = Promise.withResolvers<void>();
    tails.set(key, done.promise);
    // A restored or coalesced call can settle early. Never let its successor overtake the predecessor.
    releases.set(call.id, () => done.resolve(previous));
    if (call.name !== 'files.read') mutations.add(call.id);
  }
  return {
    readiness: new Map([...releases.keys()].map((id) => [id, waits.get(id)])),
    waits,
    mutationBatch: (id: string) => (mutations.size > 1 && mutations.has(id) ? batch : undefined),
    complete: (id: string) => releases.get(id)?.(),
  };
}

// A Worker can disappear before posting its final completion signal. Cancellation
// retires only pending dependencies, never an adapter that has already started.
export async function waitForFileCall<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  // A batch-only stop must flow through normal undispatched receipt handling.
  const batchOnly = () => signal.reason?.code === 'tool_batch_stopped';
  if (signal.aborted && batchOnly()) return pending;
  signal.throwIfAborted();
  const cancelled = Promise.withResolvers<never>();
  const abort = () => {
    if (!batchOnly()) cancelled.reject(signal.reason);
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const result = await Promise.race([pending, cancelled.promise]);
    if (!batchOnly()) signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
