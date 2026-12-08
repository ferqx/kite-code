import { createHash } from 'node:crypto';
import {
  type AgentClient,
  ClientError,
  type Message,
  parseCursorSequence,
  type SessionView,
} from '@kite-ai/client';
import { readNativeBodyChunks } from '../src/native-body-chunks';

type Scope = { storeId: string; workspaceId: string; sessionId: string };
type Client = Pick<
  AgentClient,
  | 'serverInfo'
  | 'getSessionState'
  | 'listMessages'
  | 'listMessageChanges'
  | 'readMessageText'
  | 'getExecution'
  | 'getModelOutput'
>;
const readOptions = () => ({ signal: AbortSignal.timeout(10000) });
const unavailable = () => new ClientError('session_markdown_unavailable');
const changed = () => new ClientError('session_markdown_history_changed');

function isDialogue(message: Message) {
  return (
    (message.role === 'user' || message.role === 'assistant') &&
    !message.compression &&
    !message.agentMessage &&
    !message.agentResult &&
    !message.humanInput?.duplicateOfMessageId &&
    message.inputKind !== 'interaction.answer' &&
    message.inputKind !== 'result.include'
  );
}

function bodyIdentity(message: Message) {
  return JSON.stringify([
    message.seq,
    message.role,
    message.status,
    message.runId,
    message.content,
    message.contentFormat,
    message.deferredText,
    message.outputBody,
    message.originMessage,
  ]);
}

async function readDeferredText(client: Client, scope: Scope, message: Message, check: () => void) {
  const { bytes, sha256 } = message.deferredText!;
  const length = Number(bytes);
  if (!Number.isSafeInteger(length) || length <= 0) throw unavailable();
  const body = await readNativeBodyChunks({
    byteLength: length,
    kind: 'messages.text',
    readId: message.id,
    check,
    invalid: unavailable,
    read: async (offset) => {
      const chunk = await client.readMessageText(
        scope.sessionId,
        message.id,
        { storeId: scope.storeId, seq: message.seq, sha256, offset: String(offset) },
        readOptions(),
      );
      if (
        chunk.storeId !== scope.storeId ||
        chunk.sessionId !== scope.sessionId ||
        chunk.messageId !== message.id ||
        chunk.seq !== message.seq ||
        chunk.sha256 !== sha256 ||
        chunk.bytes !== bytes ||
        chunk.offset !== String(offset)
      )
        throw unavailable();
      return {
        kind: 'messages.text',
        readId: message.id,
        offset,
        nextOffset: Number(chunk.nextOffset),
        eof: chunk.nextOffset === bytes,
        data: chunk.data,
      };
    },
  });
  if (createHash('sha256').update(body).digest('hex') !== sha256) throw unavailable();
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
}

async function readModelText(client: Client, scope: Scope, message: Message, check: () => void) {
  const body = message.outputBody!;
  if (body.readAvailability === 'unsupported') throw unavailable();
  const origin = message.originMessage;
  const sourceId = origin?.sessionId ?? scope.sessionId;
  const runId = origin ? origin.runId : message.runId;
  if (!runId) throw unavailable();
  if (origin) {
    const execution = await client.getExecution(body.executionId, readOptions());
    check();
    if (
      execution.id !== body.executionId ||
      execution.kind !== 'model' ||
      execution.sessionId !== sourceId ||
      execution.runId !== runId ||
      execution.originStoreId !== origin.storeId
    )
      throw unavailable();
  }
  // The Client verifies the canonical body hash, byte counts and transport EOF.
  const snapshot = await client.getModelOutput(sourceId, body.executionId, {
    expectedStoreId: scope.storeId,
    ...readOptions(),
  });
  check();
  if (
    snapshot.storeId !== scope.storeId ||
    snapshot.sessionId !== sourceId ||
    snapshot.executionId !== body.executionId ||
    snapshot.runId !== runId ||
    snapshot.output.complete !== body.complete ||
    snapshot.contentBytes !== body.contentBytes ||
    snapshot.reasoningBytes !== body.reasoningBytes ||
    snapshot.output.toolCalls.length !== body.toolCallCount
  )
    throw changed();
  return snapshot.output.content;
}

async function verifyUnchanged(
  client: Client,
  scope: Scope,
  before: SessionView,
  after: SessionView,
  bodies: Map<string, string>,
  check: () => void,
) {
  if (
    after.session.nextSeq !== before.session.nextSeq ||
    after.session.contextSelectionId !== before.session.contextSelectionId ||
    after.session.controlRevision !== before.session.controlRevision ||
    after.session.title !== before.session.title
  )
    throw changed();
  const upperCursor = after.snapshotCursor;
  let afterCursor = before.snapshotCursor;
  if (afterCursor === upperCursor) return;
  if (
    parseCursorSequence(afterCursor) > parseCursorSequence(upperCursor) ||
    !client.serverInfo?.capabilities.includes('message_changes')
  )
    throw changed();
  // A different session may write while this one is copied. Recheck only the
  // projected dialogue that will be put on the clipboard.
  let afterSeq = '0';
  while (afterCursor !== upperCursor) {
    const delta = await client.listMessageChanges(
      scope.sessionId,
      {
        storeId: scope.storeId,
        upperSeq: before.session.nextSeq,
        afterCursor,
        upperCursor,
        afterSeq,
        previews: 'true',
      },
      readOptions(),
    );
    check();
    const cursor = parseCursorSequence(delta.nextCursor);
    if (
      cursor <= parseCursorSequence(afterCursor) ||
      cursor > parseCursorSequence(upperCursor) ||
      (delta.nextAfterSeq !== null &&
        (parseCursorSequence(delta.nextAfterSeq) <= parseCursorSequence(afterSeq) ||
          parseCursorSequence(delta.nextAfterSeq) > parseCursorSequence(before.session.nextSeq)))
    )
      throw unavailable();
    if (
      delta.removedIds.some((id) => bodies.has(id)) ||
      delta.messages.some((row) =>
        isDialogue(row) ? bodies.get(row.id) !== bodyIdentity(row) : bodies.has(row.id),
      )
    )
      throw changed();
    if (delta.nextAfterSeq !== null) afterSeq = delta.nextAfterSeq;
    else {
      afterCursor = delta.nextCursor;
      afterSeq = '0';
    }
  }
}

/** Reads exactly the normal public transcript of a verified directory row. */
export async function readSessionMarkdown(client: Client, scope: Scope, check: () => void) {
  const snapshot = async () => {
    check();
    const value = await client.getSessionState(scope.sessionId, readOptions());
    check();
    if (
      value.storeId !== scope.storeId ||
      value.session.id !== scope.sessionId ||
      value.session.workspaceId !== scope.workspaceId ||
      value.session.parentSessionId !== null ||
      value.session.deletedAt !== null ||
      value.session.historyPurgedAt !== undefined
    )
      throw unavailable();
    return value;
  };
  const before = await snapshot();
  const upperSeq = before.session.nextSeq;
  const title = (before.session.title.trim() || '新对话')
    .replace(/\s+/gu, ' ')
    .replace(/[\\`*_{}[\]()#+.!<>|&-]/gu, '\\$&');
  const blocks = [`# ${title}`];
  let last = 0n;
  let limit = 100;
  const upper = parseCursorSequence(upperSeq);
  const seen = new Set<string>();
  const bodies = new Map<string, string>();
  while (last < upper) {
    check();
    let page: Message[];
    try {
      page = await client.listMessages(scope.sessionId, {
        afterSeq: String(last),
        upperSeq,
        limit,
        previews: true,
        ...readOptions(),
      });
    } catch (error) {
      if (!(error instanceof ClientError) || error.code !== 'response_too_large' || limit === 1)
        throw error;
      limit = Math.max(1, Math.floor(limit / 2));
      continue;
    }
    check();
    if (page.length > limit) throw unavailable();
    for (const row of page) {
      const seq = parseCursorSequence(row.seq);
      if (row.sessionId !== scope.sessionId || seen.has(row.id) || seq <= last || seq > upper)
        throw unavailable();
      seen.add(row.id);
      last = seq;
      if (!isDialogue(row)) continue;
      if (row.contentFormat === 'unsupported') throw unavailable();
      bodies.set(row.id, bodyIdentity(row));
      let content = row.content;
      if (row.outputBody)
        content =
          row.outputBody.contentBytes === '0' ? '' : await readModelText(client, scope, row, check);
      else if (row.deferredText) content = await readDeferredText(client, scope, row, check);
      if (content) {
        const role = row.role === 'user' ? '用户' : '助手';
        const partial =
          row.status === 'incomplete' || row.outputBody?.complete === false ? '（未完成）' : '';
        blocks.push(`## ${role}${partial}\n\n${content}`);
      }
    }
    if (page.length < limit) break;
  }
  const after = await snapshot();
  await verifyUnchanged(client, scope, before, after, bodies, check);
  check();
  return `${blocks.join('\n\n')}\n`;
}
