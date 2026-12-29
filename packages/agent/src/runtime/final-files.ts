import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { ContextSources } from '../context';
import { readModelOutput } from '../model-output';
import {
  type FinalFileBatch,
  outputCollectionLimits as limits,
  outputMediaType,
} from '../output-files';
import type { RunRecord } from '../storage/types';
import type { AgentRuntime } from './core';

const digest = (input: string[]) =>
  createHash('sha256').update(JSON.stringify(input)).digest('hex');

// Match the desktop renderer's syntax without importing UI code into the runtime.
const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkCjkFriendly)
  .use(remarkMath)
  .freeze();

type Destination = { url: string; title?: string | null };

export function fileLinks(content: string) {
  const marked = new Set<string>();
  const linked = new Set<string>();
  const tree = parser.parse(content);
  const definitions = new Map<string, Destination>();
  const targets: (Destination | { identifier: string })[] = [];
  const stack = [...tree.children].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if (node.type === 'blockquote' || node.type === 'delete') continue;
    if (node.type === 'definition' && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
    if (
      node.type === 'link' ||
      node.type === 'image' ||
      node.type === 'linkReference' ||
      node.type === 'imageReference'
    )
      targets.push(node);
    if ('children' in node)
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  for (const target of targets) {
    const destination = 'url' in target ? target : definitions.get(target.identifier);
    const path = destination?.url;
    if (
      !path ||
      path.length > 4096 ||
      /[?#]/u.test(path) ||
      path.startsWith('//') ||
      (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^(?:file:\/\/|[a-z]:[\\/])/i.test(path))
    )
      continue;
    if (destination.title === 'kite:deliver') {
      marked.add(path);
      linked.delete(path);
      if (marked.size >= limits.entries) break;
    } else if (!marked.has(path) && linked.size < limits.entries) linked.add(path);
  }
  // A long list of references must not crowd out an explicit delivery further down.
  return { marked, linked: [...linked].slice(0, limits.entries - marked.size) };
}

export async function finalFiles(
  runtime: AgentRuntime,
  run: RunRecord,
  subjectId: string,
  read: ContextSources['finalFile'],
  signal: AbortSignal,
) {
  const { store, artifacts } = runtime.options;
  if (!read || !artifacts?.stageFinalFile) return;
  // The first streamed token can predate the last file write. Freeze one cutoff
  // when the complete run enters settlement, before any candidate is inspected.
  const throughMs = Date.now();
  const { sessionId, originStoreId: storeId } = run;
  const [message] = await store.listMessages(sessionId, { limit: 1, newestFirst: true });
  const executionId = message?.sourceIds?.[0];
  if (
    !message ||
    !executionId ||
    message.sourceIds?.length !== 1 ||
    message.runId !== run.id ||
    message.role !== 'assistant' ||
    message.status !== 'complete' ||
    message.toolCalls?.length
  )
    return;
  let content = message.content;
  if (message.modelOutput) {
    if (!message.modelOutput.complete) return;
    if (BigInt(message.modelOutput.contentBytes) !== BigInt(Buffer.byteLength(content))) {
      const full = await readModelOutput(
        message.modelOutput,
        { storeId, sessionId, subjectId, executionId },
        (ref) => runtime.readBody(ref, signal, storeId),
        signal,
      );
      if (!full.complete || full.toolCalls.length) return;
      content = full.content;
    }
  }
  if (!content.includes('[')) return;
  const { marked, linked } = fileLinks(content);
  if (!marked.size && !linked.length) return;
  const turn =
    linked.length && run.conversationTurnId && run.conversationTurnId !== run.id
      ? await store.getRun(run.conversationTurnId)
      : run;
  const window =
    turn &&
    turn.originStoreId === storeId &&
    turn.sessionId === sessionId &&
    Number.isSafeInteger(turn.createdAt) &&
    turn.createdAt > 0 &&
    turn.createdAt <= throughMs
      ? { fromMs: turn.createdAt, throughMs }
      : undefined;
  const records: FinalFileBatch['records'] = [];
  const seen = new Set<string>();
  const destinations = new Map<string, string[]>();
  let guard: FinalFileBatch['guard'] | undefined;
  let total = 0;
  let aliasesOnly = false;
  for (const href of [...marked, ...(window ? linked : [])]) {
    signal.throwIfAborted();
    // The file budget limits new snapshots, not later links to an existing one.
    const snapshot = await read(
      href,
      signal,
      seen,
      aliasesOnly || records.length >= limits.files,
      marked.has(href) ? undefined : window,
    ).catch(() => {
      signal.throwIfAborted();
      return undefined;
    });
    if (!snapshot) continue;
    guard ??= snapshot.guard;
    if (!isDeepStrictEqual(guard, snapshot.guard)) return;
    const target = digest([storeId, sessionId, message.id, snapshot.linkPath]);
    const existing = destinations.get(snapshot.objectKey);
    if (existing) {
      if (!existing.includes(target)) existing.push(target);
      continue;
    }
    if (!snapshot.bytes || seen.has(snapshot.absolute)) continue;
    if (total + snapshot.bytes.byteLength > limits.batchBytes) {
      aliasesOnly = true;
      continue;
    }
    total += snapshot.bytes.byteLength;
    const { bytes, path, absolute } = snapshot;
    seen.add(absolute);
    seen.add(snapshot.objectKey);
    const fileId = digest([
      storeId,
      sessionId,
      message.id,
      absolute,
      createHash('sha256').update(bytes).digest('hex'),
    ]);
    const reference = await artifacts.stageFinalFile({
      expectedStoreId: storeId,
      sessionId,
      subjectId,
      scope: { kind: 'session', id: sessionId },
      refId: 'reply-' + fileId,
      mediaType: outputMediaType(path),
      content: bytes,
      signal,
    });
    signal.throwIfAborted();
    const replyTargetKeys = [target];
    destinations.set(snapshot.objectKey, replyTargetKeys);
    records.push({
      replyTargetKeys,
      revisionKey: snapshot.objectKey,
      fileId,
      finalMessageId: message.id,
      sourceExecutionId: executionId,
      sourceRunId: run.id,
      collectionId: null,
      reference,
      mediaType: reference.mediaType,
      size: reference.size,
      name: path.split('/').at(-1)!,
      relativePath: path,
      replyKeys: [
        snapshot.external
          ? digest([storeId, sessionId, 'external', absolute])
          : digest([storeId, sessionId, path]),
        digest([storeId, sessionId, absolute]),
      ],
      publishedAt: new Date().toISOString(),
    });
  }
  return guard ? { guard, records } : undefined;
}
