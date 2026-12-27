import { ClientError, type Message } from '@kite-ai/client';
import type { ConversationHistoryStart } from '@kite-ai/ui/desktop';
import { sameNativeDisplayValue } from './native-display-cache';

/** A preview extends a complete prefix only when their verified ranges meet. */
export function nativeHistoryStart(
  beforeSeq: string | null | undefined,
  coveredThrough?: string,
): ConversationHistoryStart {
  return beforeSeq === null ||
    (beforeSeq !== undefined &&
      coveredThrough !== undefined &&
      BigInt(beforeSeq) <= BigInt(coveredThrough) + 1n)
    ? 'included'
    : 'unconfirmed';
}

export const nativeHistoryUserInput = (message: Message) =>
  message.role === 'user' &&
  !message.agentMessage &&
  !message.agentResult &&
  (message.inputKind === undefined ||
    message.inputKind === 'input.follow_up' ||
    (message.inputKind === 'interaction.answer' &&
      !message.originMessage &&
      message.answerDeliveryKind === 'input.follow_up'));

/** Older rows grow the visible opening only when they establish its input or add prose it needs. */
export function shouldPresentEarlierHistory(
  messages: readonly Message[],
  beforeSeq: string | null,
  needsHistory: boolean,
  hasOpeningInput: boolean,
) {
  return (
    beforeSeq === null ||
    (!hasOpeningInput && messages.some(nativeHistoryUserInput)) ||
    (needsHistory &&
      messages.some(
        (message) =>
          nativeHistoryUserInput(message) ||
          (message.role === 'assistant' && message.content.trim()),
      ))
  );
}

type ChangePage = {
  messages: Message[];
  highWaterSeq: string;
  nextAfterSeq: string | null;
  changes?: { afterCursor: string; upperCursor: string; nextCursor: string; removedIds: string[] };
};

/** A cursor covers a batch only after its last candidate page has arrived. */
export async function readNativeHistoryChangeBatch({
  sessionId,
  afterCursor,
  upperCursor,
  upperSeq: expectedHighWater,
  readPage,
}: {
  sessionId: string;
  afterCursor: string;
  upperCursor: string;
  upperSeq?: string;
  readPage: (afterSeq: string, upperSeq: string | undefined) => Promise<ChangePage | undefined>;
}) {
  const updates = new Map<string, Message>();
  const removed = new Set<string>();
  let afterSeq = '0';
  let nextCursor: string | undefined;
  let upperSeq = expectedHighWater;
  while (true) {
    const page = await readPage(afterSeq, upperSeq);
    if (!page) return;
    const covered = page.changes;
    if (
      (upperSeq !== undefined && page.highWaterSeq !== upperSeq) ||
      !covered ||
      covered.afterCursor !== afterCursor ||
      covered.upperCursor !== upperCursor ||
      BigInt(covered.nextCursor) <= BigInt(afterCursor) ||
      BigInt(covered.nextCursor) > BigInt(upperCursor) ||
      (nextCursor !== undefined && nextCursor !== covered.nextCursor)
    )
      throw new ClientError('history_page_identity_mismatch');
    nextCursor = covered.nextCursor;
    upperSeq = page.highWaterSeq;
    let last = BigInt(afterSeq);
    for (const message of page.messages) {
      const sequence = BigInt(message.seq);
      if (
        message.sessionId !== sessionId ||
        updates.has(message.id) ||
        removed.has(message.id) ||
        sequence <= last ||
        sequence > BigInt(upperSeq)
      )
        throw new ClientError('history_page_sequence_mismatch');
      last = sequence;
      updates.set(message.id, message);
    }
    for (const id of covered.removedIds) {
      if (updates.has(id) || removed.has(id))
        throw new ClientError('history_page_identity_mismatch');
      removed.add(id);
    }
    if (page.nextAfterSeq === null) return { updates, removed, nextCursor, upperSeq };
    if (
      BigInt(page.nextAfterSeq) <= BigInt(afterSeq) ||
      BigInt(page.nextAfterSeq) < last ||
      BigInt(page.nextAfterSeq) > BigInt(upperSeq)
    )
      throw new ClientError('history_page_cursor_mismatch');
    afterSeq = page.nextAfterSeq;
  }
}

export function nativeHistoryPositions(rows: readonly Message[]) {
  return new Map(rows.map((row, index) => [row.id, index]));
}

/** Same-sequence edits retain all untouched rows, including earlier user inputs. */
export function mergeNativeHistoryRows(
  rows: Message[],
  updates: Iterable<Message>,
  removed: ReadonlySet<string>,
  positions = nativeHistoryPositions(rows),
  retain = (row: Message, previous?: Message) =>
    previous && sameNativeDisplayValue(row, previous) ? previous : row,
) {
  let messages = rows;
  const inserted: Message[] = [];
  const omit = new Set(removed);
  for (const update of updates) {
    const position = positions.get(update.id) ?? -1;
    const previous = rows[position];
    const message = retain(update, previous);
    if (!previous) inserted.push(message);
    else if (previous.seq !== message.seq) {
      omit.add(message.id);
      inserted.push(message);
    } else if (message !== previous) {
      if (messages === rows) messages = rows.slice();
      messages[position] = message;
    }
  }
  const tail = messages.at(-1);
  if (omit.size || (tail && inserted.length && BigInt(inserted[0]!.seq) <= BigInt(tail.seq))) {
    messages = messages
      .filter((row) => !omit.has(row.id))
      .concat(inserted)
      .sort((left, right) => {
        const a = BigInt(left.seq),
          b = BigInt(right.seq);
        return a === b ? 0 : a < b ? -1 : 1;
      });
    for (let index = 1; index < messages.length; index++)
      if (messages[index - 1]!.seq === messages[index]!.seq)
        throw new ClientError('history_page_sequence_mismatch');
    return { messages, positions: nativeHistoryPositions(messages) };
  }
  for (const [index, message] of inserted.entries())
    positions.set(message.id, messages.length + index);
  return { messages: inserted.length ? messages.concat(inserted) : messages, positions };
}

/** A recent window confirms its rows and leaves the last reading elsewhere intact. */
export function mergeNativeHistoryWindow(
  rows: Message[],
  window: Message[],
  positions?: Map<string, number>,
) {
  if (!rows.length) return { messages: window, positions: nativeHistoryPositions(window) };
  const windowIds = new Map(window.map((row) => [row.seq, row.id]));
  const replaced = new Set<string>();
  for (const { id, seq } of rows) {
    const windowId = windowIds.get(seq);
    if (windowId !== undefined && windowId !== id) replaced.add(id);
  }
  return mergeNativeHistoryRows(rows, window, replaced, positions);
}
