import { createHash } from 'node:crypto';
import type { ArtifactContentStore } from '../artifact-port';
import { canonicalJson } from '../json';
import { bodyReference, jsonBody, persistedModelRequest } from '../model-body';
import { AgentError, type Json, type ToolCall } from '../storage/types';
import { privateHistoryText, type ReviewHistoryItem, readReviewHistory } from './review-history';

// Private reservation only. Never append the raw request or its source IDs to
// a review, trace, durable decision, or tool message.
export type IssuingRequest = {
  input: Json;
  id: string;
  model: string;
  sources: string[];
  origins: string[];
  events: { id: string; call?: string; issuer?: string; covered?: boolean }[];
  checkpoint?: string;
  checkpointInputs?: Pick<IssuingRequest, 'input' | 'id' | 'model' | 'sources'>[];
  summaries: string[];
  reply?: ReviewHistoryItem;
};
type Projection = {
  sequence: string[];
  replies: Map<number, string>;
  summary?: string;
  current?: string;
  covered?: number[];
};
function invalid(): never {
  throw new AgentError('action_review_context_unverifiable');
}

async function verifiedRequest(
  record: Pick<IssuingRequest, 'input' | 'id' | 'model' | 'sources'>,
  artifacts: ArtifactContentStore | undefined,
  storeId: string,
  sessionId: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const saved = record.input;
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return invalid();
  const body = bodyReference(saved.body);
  let value: Json = saved;
  if (body) {
    const ref = body.reference;
    if (
      !artifacts ||
      ref.storeId !== storeId ||
      ref.sessionId !== sessionId ||
      ref.scope.kind !== 'session' ||
      ref.scope.id !== sessionId ||
      BigInt(ref.size) > 64n * 1024n * 1024n
    )
      return invalid();
    const bytes = artifacts.readReference
      ? await artifacts.readReference({ expectedStoreId: storeId, reference: ref, signal })
      : await artifacts.read({
          expectedStoreId: storeId,
          sessionId,
          subjectId: ref.subjectId,
          scope: ref.scope,
          refId: ref.id,
          signal,
        });
    signal.throwIfAborted();
    if (
      String(bytes.length) !== ref.size ||
      createHash('sha256').update(bytes).digest('hex') !== ref.hash
    )
      return invalid();
    value = jsonBody(bytes);
  }
  const request = persistedModelRequest(value);
  if (
    request.requestId !== record.id ||
    request.modelId !== record.model ||
    canonicalJson(request.messages.flatMap((m) => m.sourceIds ?? [])) !==
      canonicalJson(record.sources) ||
    (body &&
      (request.requestId !== saved.requestId ||
        request.modelId !== saved.modelId ||
        canonicalJson(
          request.tools.map(({ id, definitionVersion }) => ({ id, definitionVersion })),
        ) !== canonicalJson(saved.tools ?? null)))
  )
    return invalid();
  return request;
}

export async function readIssuingRequest(
  record: IssuingRequest,
  items: ReviewHistoryItem[],
  artifacts: ArtifactContentStore | undefined,
  storeId: string,
  sessionId: string,
  signal: AbortSignal,
): Promise<Projection> {
  const request = await verifiedRequest(record, artifacts, storeId, sessionId, signal);
  if (record.checkpointInputs) {
    const covered = new Set<string>();
    for (const input of record.checkpointInputs) {
      const checkpoint = await verifiedRequest(input, artifacts, storeId, sessionId, signal);
      for (const m of checkpoint.messages) {
        if ((m.role === 'assistant' || m.role === 'tool') && m.sourceIds?.length === 1)
          covered.add(m.sourceIds[0]!);
      }
    }
    if (record.events.some((e) => e.covered && !covered.has(e.id))) return invalid();
  }
  const origins = new Map(record.origins.map((id, i) => [id, i]));
  const events = new Map(record.events.map(({ id }, i) => [id, i]));
  const calls = new Map<string, number>();
  for (const message of request.messages)
    if (message.role === 'tool' && message.sourceIds?.length === 1 && message.toolCallId) {
      const i = events.get(message.sourceIds[0]!);
      if (
        i !== undefined &&
        items[i]?.kind === 'tool' &&
        record.events[i]?.call === message.toolCallId
      )
        calls.set(JSON.stringify([record.events[i]?.issuer, message.toolCallId]), i);
    }
  const seen = new Set<string>();
  const projection: Projection = { sequence: [], replies: new Map() };
  for (const m of request.messages) {
    if (m.role === 'system' || m.sourceIds?.length !== 1) continue;
    const id = m.sourceIds[0]!;
    const index = events.get(id),
      origin = origins.get(id);
    const item = index === undefined ? undefined : items[index];
    // The compressed summary has the transport role user. Its contents can
    // never become an authority entry, selected answer or object proof.
    if (m.role === 'user' && record.summaries.includes(id)) {
      if (m.content && m.content.length <= 8192 && !privateHistoryText(m.content)) {
        projection.summary = m.content;
      }
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    if (origin !== undefined && m.role === 'user') projection.sequence.push('u' + origin);
    if (m.role === 'assistant')
      for (const call of m.toolCalls ?? []) {
        const linked = calls.get(JSON.stringify([id, call.id]));
        if (linked === undefined) continue;
        projection.sequence.push('h' + linked);
        // The public search filter is not the internal connect intent. Only
        // disclose an exact match to an already public name, never free text.
        const receipt = items[linked];
        const model = (call as ToolCall).model;
        if (
          receipt?.kind === 'tool' &&
          receipt.discovery &&
          model?.name === 'search_tools' &&
          model.mcpEnvelope
        ) {
          try {
            const query = JSON.parse(model.mcpEnvelope)?.query;
            const match = receipt.discovery;
            if (typeof query === 'string' && (query === match.remoteName || query === match.name))
              match.exactQuery = query;
          } catch {
            // A missing filter does not invalidate an observed search result.
          }
        }
      }
    if (index === undefined || !item) continue;
    if (
      m.role === 'assistant' &&
      item.kind === 'assistant' &&
      m.content &&
      !item.partial &&
      m.content === item.text
    ) {
      projection.sequence.push('h' + index);
      if (!privateHistoryText(m.content)) projection.replies.set(index, m.content);
    }
    // Only the host's existing, bounded, verified fields may describe a
    // tool. Do not parse untrusted tool text for new observations.
    if (
      m.role === 'tool' &&
      item.kind === 'tool' &&
      m.toolCallId &&
      record.events[index]?.call === m.toolCallId
    )
      projection.sequence.push('h' + index + 'r');
  }
  if (record.checkpoint) {
    // Recovered originals are separate from the issuing request's projected
    // prefix. The normal timeline binds them to their original position.
    projection.covered = [];
    for (const [index, event] of record.events.entries()) {
      if (event.covered) projection.covered.push(index);
      const entry = items[index];
      if (
        event.covered &&
        entry?.kind === 'assistant' &&
        !entry.partial &&
        entry.text &&
        !privateHistoryText(entry.text)
      )
        projection.replies.set(index, entry.text);
    }
  }
  if (record.reply) {
    const [reply] = await readReviewHistory([record.reply], artifacts, storeId, signal);
    if (
      reply?.kind === 'assistant' &&
      !reply.partial &&
      reply.text &&
      reply.text.length <= 4096 &&
      !privateHistoryText(reply.text)
    )
      projection.current = reply.text;
  }
  return projection;
}

// Enrich the actual chronology in place of sending a second transcript.
// Give all previously selected authority and receipt fields priority.
export function includeDecision(
  payload: string,
  projection: Projection,
  positions: number[],
  limit: number,
) {
  const data = JSON.parse(payload);
  const entries: {
    ref: string;
    kind: string;
    text?: string;
    omitted?: boolean;
    truncated?: boolean;
    complete?: boolean;
  }[] = data.history?.entries ?? [];
  const byRef = new Map(entries.filter((e) => !e.omitted).map((e) => [e.ref, e]));
  const refs = new Map(positions.map((p, i) => ['u' + p, 'context[' + i + ']']));
  const sequence = projection.sequence.flatMap((k) => {
    const ref = refs.get(k);
    if (ref) return [ref];
    if (!byRef.has(k)) return [];

    return [k];
  });
  // Keep a whole reply or retain the existing labelled excerpt. Never
  // concatenate disjoint snippets into a new instruction.
  for (const [i, text] of [...projection.replies].reverse()) {
    const entry = byRef.get('h' + i);
    if (!entry?.truncated || entry.kind !== 'assistant' || text.length > limit) continue;
    const prev = { ...entry };
    entry.text = text;
    entry.complete = true;
    delete entry.truncated;
    if (JSON.stringify(data).length > limit) Object.assign(entry, prev);
  }
  const prior = JSON.stringify(data);
  const background: Record<string, unknown> = {};
  const append = (name: string, value: unknown) => {
    background[name] = value;
    if (JSON.stringify({ ...data, decisionBackground: background }).length > limit)
      delete background[name];
  };
  if (sequence.some((s) => s.startsWith('h'))) append('priorInputsInOrder', sequence);
  if (projection.covered?.length) {
    const restored = projection.covered.flatMap((i) => {
      const entry = byRef.get('h' + i);
      return entry && entry.complete !== false ? ['h' + i] : [];
    });
    if (restored.length) append('recoveredOriginals', restored);
    if (restored.length !== projection.covered.length) append('partialRecovery', true);
  } else if (projection.summary) append('untrustedEarlierSummary', projection.summary);
  if (projection.current) append('assistantAtProposal', projection.current);
  if (!Object.keys(background).length) return prior;
  // No untrusted value ever enters the array used for literal consent checks.
  const { context, history, task, ...operation } = data;
  return JSON.stringify({ context, history, task, decisionBackground: background, ...operation });
}
