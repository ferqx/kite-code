import { dirname, resolve } from 'node:path';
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
  const tails = new Map<string, Promise<boolean>>();
  // Keep exact lexical paths and aggregate descendant tails separately. A
  // lookup touches only this path's ancestors, not every other file in a batch.
  type PathTails = {
    all?: Promise<boolean>;
    mutations?: Promise<boolean>;
    creators?: Promise<boolean>;
  };
  const pathTails = new Map<string, PathTails>();
  const descendants = new Map<string, PathTails>();
  const combine = (prior: Promise<boolean> | undefined, current: Promise<boolean>) =>
    prior ? Promise.all([prior, current]).then(([a, b]) => a || b) : current;
  // A native write can also create a missing ancestor. Capture prior-only
  // mutation completion at each ancestor before inserting this call. Later
  // native prepare supplies the actual missing probe, not an input path hint.
  type CreationPredecessor = { ready: boolean; completed: Promise<void> };
  const creation = new Map<string, Map<string, CreationPredecessor>>();
  const completion = new WeakMap<Promise<boolean>, CreationPredecessor>();
  const predecessor = (pending: Promise<boolean>) => {
    let value = completion.get(pending);
    if (!value) {
      const gate = {
        ready: false,
        completed: pending.then(() => {
          gate.ready = true;
        }),
      };
      value = gate;
      completion.set(pending, gate);
    }
    return value;
  };
  const normalize = (path: string) => {
    const absolute = root ? resolve(root, path) : resolve(path);
    return process.platform === 'darwin' || process.platform === 'win32'
      ? absolute.normalize('NFC').toUpperCase().toLowerCase()
      : absolute;
  };
  const waits = new Map<string, Promise<boolean>>();
  const exactRetirements = new Set<string>();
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
    let normalized: string;
    let creator = false;
    try {
      const input = JSON.parse(call.arguments);
      const path = input?.path;
      if (typeof path !== 'string' || !path) continue;
      key = queueKey?.(root, path) ?? (root ? resolve(root, path) : path);
      normalized = normalize(path);
      // Only native create writes without a retained baseline can create
      // missing parent directories. Edits and explicit overwrites cannot.
      creator =
        call.name === 'files.write' &&
        definition.version === '3' &&
        !Object.hasOwn(input, 'base') &&
        !Object.hasOwn(input, 'baseRef');
    } catch {
      continue;
    }
    const mutating = call.name !== 'files.read';
    const relevant = mutating ? 'all' : 'mutations';
    const parents: string[] = [];
    for (
      let current = normalized, parent = dirname(current);
      parent !== current;
      current = parent, parent = dirname(current)
    )
      parents.push(parent);
    if (mutating) {
      const priorProbes = new Map<string, CreationPredecessor>();
      for (const parent of parents) {
        const pending = descendants.get(parent)?.creators;
        if (pending) priorProbes.set(parent, predecessor(pending));
      }
      if (priorProbes.size) creation.set(call.id, priorProbes);
    }
    const related = new Set<Promise<boolean>>();
    const add = (pending?: Promise<boolean>) => {
      if (pending) related.add(pending);
    };
    add(tails.get(key));
    const exactPath = pathTails.get(normalized);
    add(exactPath?.all);
    // Pure reads of ancestor/descendant paths need no effect dependency.
    for (const parent of parents) add(pathTails.get(parent)?.[relevant]);
    add(descendants.get(normalized)?.[relevant]);
    const previous = related.size
      ? Promise.all([...related]).then((values) => values.some(Boolean))
      : undefined;
    if (previous) waits.set(call.id, previous);
    const done = Promise.withResolvers<boolean>();
    tails.set(key, done.promise);
    pathTails.set(normalized, {
      all: done.promise,
      mutations: mutating ? done.promise : exactPath?.mutations,
    });
    for (const parent of parents) {
      const prior = descendants.get(parent);
      descendants.set(parent, {
        all: combine(prior?.all, done.promise),
        mutations: mutating ? combine(prior?.mutations, done.promise) : prior?.mutations,
        creators: creator ? combine(prior?.creators, done.promise) : prior?.creators,
      });
    }
    // A restored or coalesced call can settle early. Never let its successor overtake the predecessor.
    releases.set(call.id, () =>
      done.resolve(
        previous
          ? previous.then((blocked) => blocked || exactRetirements.has(call.id))
          : exactRetirements.has(call.id),
      ),
    );
    if (mutating) mutations.add(call.id);
  }
  return {
    readiness: new Map([...releases.keys()].map((id) => [id, waits.get(id)?.then(() => {})])),
    observeCreation(id: string) {
      const prior = creation.get(id);
      if (!prior) return;
      // Capture the unresolved prior-only slots before the asynchronous
      // native policy observation. Completion during that observation still
      // requires a fresh decision; completion before it does not.
      const pending = new Map([...prior].filter(([, gate]) => !gate.ready));
      if (!pending.size) return;
      return (probe: string) => pending.get(normalize(probe))?.completed;
    },
    retire: (id: string) => exactRetirements.add(id),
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
