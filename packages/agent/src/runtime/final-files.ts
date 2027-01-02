import { createHash } from 'node:crypto';
import { extname } from 'node:path';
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
import { AgentError, type ArtifactReference, type RunRecord } from '../storage/types';
import type { AgentRuntime } from './core';

const digest = (input: string[]) =>
  createHash('sha256').update(JSON.stringify(input)).digest('hex');
const contentHash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

// Run reasons are public. Never include a parent path, unsafe name or storage exception.
function deliveryFailure(path: string) {
  const name = path.split('/').at(-1);
  const code = 'final_file_delivery_failed';
  if (
    !name ||
    name.length > 160 ||
    name !== name.trim() ||
    name === '.' ||
    name === '..' ||
    /[\\/:\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name)
  )
    return new AgentError(code);
  return new AgentError(`${code}:${name}`);
}

// Match the desktop renderer's syntax without importing UI code into the runtime.
const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkCjkFriendly)
  .use(remarkMath)
  .freeze();

// Keep automatic delivery narrower than the set of files the desktop can open.
// Match the link target, never the visible label, alt text or a parent directory.
const automaticExtensions = new Set([
  '.doc',
  '.docx',
  '.odt',
  '.rtf',
  '.wps',
  '.xls',
  '.xlsx',
  '.ods',
  '.et',
  '.csv',
  '.tsv',
  '.ppt',
  '.pptx',
  '.odp',
  '.dps',
  '.pdf',
  '.md',
  '.markdown',
  '.txt',
  '.tex',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.tif',
  '.tiff',
  '.avif',
  '.heic',
  '.heif',
]);

function automaticTarget(href: string) {
  try {
    return automaticExtensions.has(extname(decodeURIComponent(href)).toLowerCase());
  } catch {
    return false;
  }
}

export function fileLinks(content: string) {
  const linked = new Set<string>();
  const tree = parser.parse(content);
  const definitions = new Map<string, string>();
  const targets: ({ url: string } | { identifier: string })[] = [];
  const stack = [...tree.children].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if (node.type === 'blockquote' || node.type === 'delete') continue;
    if (node.type === 'definition' && !definitions.has(node.identifier))
      definitions.set(node.identifier, node.url);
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
    const path = 'url' in target ? target.url : definitions.get(target.identifier);
    if (
      !path ||
      path.length > 4096 ||
      /[?#]/u.test(path) ||
      path.startsWith('//') ||
      (/^[a-z][a-z0-9+.-]*:/i.test(path) &&
        !/^(?:file:\/\/|sandbox:\/(?!\/)|[a-z]:[\\/])/i.test(path)) ||
      !automaticTarget(path)
    )
      continue;
    linked.add(path);
    if (linked.size >= limits.entries) break;
  }
  return [...linked];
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
  const linked = fileLinks(content);
  if (!linked.length) return;
  const turn =
    run.conversationTurnId && run.conversationTurnId !== run.id
      ? await store.getRun(run.conversationTurnId)
      : run;
  if (
    !turn ||
    turn.originStoreId !== storeId ||
    turn.sessionId !== sessionId ||
    !Number.isSafeInteger(turn.createdAt) ||
    turn.createdAt <= 0 ||
    turn.createdAt > throughMs
  )
    return;
  const window = { fromMs: turn.createdAt, throughMs };
  const records: FinalFileBatch['records'] = [];
  const seen = new Set<string>();
  const destinations = new Map<string, string[]>();
  let guard: FinalFileBatch['guard'] | undefined;
  let total = 0;
  for (const href of linked) {
    signal.throwIfAborted();
    const maxBytes = Math.min(limits.fileBytes, limits.batchBytes - total);
    // The file budget limits new snapshots, not later links to an existing one.
    const snapshot = await read(
      href,
      signal,
      seen,
      records.length >= limits.files,
      window,
      maxBytes,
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
    if (!snapshot.bytes || seen.has(snapshot.absolute) || snapshot.bytes.byteLength > maxBytes)
      continue;
    total += snapshot.bytes.byteLength;
    const { bytes, ...original } = snapshot;
    const { path, absolute } = original;
    const hash = contentHash(bytes);
    const fileId = digest([storeId, sessionId, message.id, absolute, hash]);
    const stage = (content: Uint8Array) =>
      artifacts.stageFinalFile!({
        expectedStoreId: storeId,
        sessionId,
        subjectId,
        scope: { kind: 'session', id: sessionId },
        refId: `reply-${fileId}`,
        mediaType: outputMediaType(path),
        content,
        signal,
      });
    let reference: ArtifactReference;
    try {
      reference = await stage(bytes);
    } catch (error) {
      signal.throwIfAborted();
      const failure = deliveryFailure(path);
      if (error instanceof AgentError && !error.retryable && error.code !== 'artifact_write_failed')
        throw failure;
      // Staging publishes no reference. Retry once under the original authorization,
      // file identity, byte digest and time window, without rerunning the producer.
      try {
        const current = await read(href, signal, seen, false, window, bytes.byteLength);
        signal.throwIfAborted();
        if (!current?.bytes) throw failure;
        const { bytes: verified, ...identity } = current;
        if (!isDeepStrictEqual(identity, original) || contentHash(verified) !== hash) throw failure;
        reference = await stage(verified);
      } catch {
        signal.throwIfAborted();
        throw failure;
      }
    }
    signal.throwIfAborted();
    seen.add(absolute);
    seen.add(snapshot.objectKey);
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
