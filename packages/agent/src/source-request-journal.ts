import { instructionToolKind, type SourceRequest } from './context';
import { canonicalJson, semanticDigest } from './json';
import { bodyReference, type ModelBodyReference } from './model-body';
import { AgentError, type ArtifactReference, type Json } from './storage/types';

export async function sourceRequestKey(request: SourceRequest) {
  return JSON.stringify([
    request.definitionId,
    request.instructionEpoch,
    await semanticDigest(request.input),
  ]);
}

export interface SourceRequestJournalIdentity {
  storeId: string;
  sessionId: string;
  subjectId: string;
  workspaceId: string;
  runId: string;
}

/** Append-only within a window. Published summaries allow a new head without rewriting old receipts. */
function sourceRequestJournalNode(
  identity: SourceRequestJournalIdentity,
  previous: ModelBodyReference | null,
  requests: readonly SourceRequest[],
): Json {
  return {
    version: 1,
    runId: identity.runId,
    sessionId: identity.sessionId,
    workspaceId: identity.workspaceId,
    previous: previous as unknown as Json,
    requests: requests as unknown as Json,
  };
}

export function createSourceRequestJournal(
  identity: SourceRequestJournalIdentity,
  publish: ((node: Json) => Promise<ModelBodyReference>) | undefined,
  resumed?: {
    sourceRequests: ReadonlyMap<string, SourceRequest>;
    sourceRequestJournal?: ModelBodyReference | null;
  },
) {
  const requests = new Map(resumed?.sourceRequests);
  let head = resumed?.sourceRequestJournal ?? null;
  // Inline checkpoints need their first journal page on upgrade.
  let pending =
    publish && resumed?.sourceRequestJournal === undefined ? [...requests.values()] : [];
  const inputs = (window: ReadonlyMap<string, SourceRequest>) =>
    [...window].filter(([key]) => key !== 'model').map(([, item]) => item);

  function replace(
    window: ReadonlyMap<string, SourceRequest>,
    published?: ModelBodyReference | null,
  ) {
    requests.clear();
    for (const [key, item] of window) requests.set(key, item);
    head = published ?? null;
    pending = publish && published === undefined ? inputs(window) : [];
  }

  async function checkpoint(retained?: ReadonlyMap<string, SourceRequest>) {
    const fields: Record<string, Json> = {};
    if (publish) {
      if (pending.length) {
        head = await publish(sourceRequestJournalNode(identity, head, pending));
        pending = [];
      }
      fields.sourceRequestJournal = head as unknown as Json;
    } else fields.sourceRequests = inputs(requests) as unknown as Json;
    if (!retained) return { fields };
    const tail = inputs(retained);
    const candidate =
      publish && tail.length ? await publish(sourceRequestJournalNode(identity, null, tail)) : null;
    fields.retainedRequests = (publish ? candidate : tail) as unknown as Json;
    // The summary carries both heads. Only Store publication selects the new window.
    return { fields, commit: () => replace(retained, candidate) };
  }

  return {
    requests,
    replace,
    checkpoint,
    async register(request: SourceRequest) {
      const key = await sourceRequestKey(request);
      if (requests.has(key)) return;
      requests.set(key, request);
      if (publish) pending.push(request);
    },
  };
}

export async function readSourceRequestJournal(
  value: Json,
  identity: SourceRequestJournalIdentity,
  read: (reference: ArtifactReference) => Promise<Json>,
  signal: AbortSignal,
): Promise<Map<string, SourceRequest>> {
  signal.throwIfAborted();
  const pages: SourceRequest[][] = [];
  const seen = new Set<string>();
  let current = value;
  while (current !== null) {
    signal.throwIfAborted();
    const head = bodyReference(current);
    const ref = head?.reference;
    if (
      !ref ||
      ref.storeId !== identity.storeId ||
      ref.sessionId !== identity.sessionId ||
      ref.subjectId !== identity.subjectId ||
      ref.scope.kind !== 'session' ||
      ref.scope.id !== identity.sessionId ||
      seen.has(ref.id)
    )
      throw new AgentError('run_continuation_invalid');
    seen.add(ref.id);
    const node = await read(ref);
    if (
      !node ||
      typeof node !== 'object' ||
      Array.isArray(node) ||
      node.version !== 1 ||
      node.runId !== identity.runId ||
      node.sessionId !== identity.sessionId ||
      node.workspaceId !== identity.workspaceId ||
      node.previous === undefined ||
      !Array.isArray(node.requests) ||
      !node.requests.length ||
      Object.keys(node).some(
        (key) =>
          !['version', 'runId', 'sessionId', 'workspaceId', 'previous', 'requests'].includes(key),
      )
    )
      throw new AgentError('run_continuation_invalid');
    const page: SourceRequest[] = [];
    for (const request of node.requests) {
      if (
        !request ||
        typeof request !== 'object' ||
        Array.isArray(request) ||
        request.sessionId !== identity.sessionId ||
        request.workspaceId !== identity.workspaceId ||
        typeof request.definitionId !== 'string' ||
        !request.definitionId ||
        request.input === undefined ||
        (request.instructionEpoch !== undefined &&
          (typeof request.instructionEpoch !== 'string' ||
            !/^\d+$/.test(request.instructionEpoch))) ||
        Object.keys(request).some(
          (key) =>
            !['sessionId', 'workspaceId', 'definitionId', 'input', 'instructionEpoch'].includes(
              key,
            ),
        )
      )
        throw new AgentError('run_continuation_invalid');
      page.push(request as unknown as SourceRequest);
    }
    pages.push(page);
    current = node.previous;
  }
  const result = new Map<string, SourceRequest>();
  for (const page of pages.reverse())
    for (const request of page) {
      signal.throwIfAborted();
      const key = await sourceRequestKey(request);
      if (result.has(key)) throw new AgentError('run_continuation_invalid');
      result.set(key, request);
    }
  return result;
}

// History coverage is by invocation, not by path. One retained write to a file
// must not keep all of its previous contents in every later dispatch check.
export function pruneCoveredToolRequests(
  requests: Map<string, SourceRequest>,
  recent: readonly import('@kite-ai/ai').ModelMessage[],
  decode: (call: import('./storage/types').ToolCall) => SourceRequest,
  epochs?: ReadonlyMap<string, string>,
) {
  const signature = (r: SourceRequest) =>
    canonicalJson([r.definitionId, r.instructionEpoch ?? null, r.input]);
  const retained = new Set<string>();
  for (const message of recent) {
    for (const call of message.toolCalls ?? []) {
      const input = decode(call);
      if (instructionToolKind(input.definitionId)) {
        const epoch = epochs?.get(message.sourceIds?.[0] ?? '');
        retained.add(signature(epochs ? { ...input, instructionEpoch: epoch } : input));
      }
    }
  }
  for (const [key, r] of requests) {
    if (instructionToolKind(r.definitionId) && !retained.has(signature(r))) requests.delete(key);
  }
}
