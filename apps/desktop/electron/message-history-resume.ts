import type { AgentClient, Message } from '@kite-ai/client';
import { NativeDisplayCache } from '../src/native-display-cache';
import { estimateNativeSnapshotBytes } from '../src/native-history-cache';

const MAX_RESUME_BYTES = 4 * 1024 * 1024;

type HistorySnapshot = { cursor: string; upperSeq: string; rows: Message[] };

export interface HistoryBaselineRead extends HistorySnapshot {
  key: string;
  afterSeq: string;
  bytes: number;
}

/** Only Main's complete Service reads can restore previously observed message identities. */
export class NativeMessageHistoryResume {
  private readonly cache = new NativeDisplayCache<HistorySnapshot>();
  private active?: { key: string; cursor: string; upperSeq: string; changed?: boolean };

  clear() {
    this.cache.clear();
    this.active = undefined;
  }

  has(key: string): boolean {
    return this.cache.get(key) !== undefined;
  }

  /** A store cursor can advance for unrelated sessions. An empty, complete
   * change page proves the original rows still describe this session. */
  async unchangedCursor(
    client: Pick<AgentClient, 'listMessageChanges'>,
    key: string,
    storeId: string,
    sessionId: string,
    upperSeq: string,
    cursor: string,
    signal: AbortSignal,
  ) {
    const saved = this.cache.get(key);
    if (
      signal.aborted ||
      !saved ||
      saved.upperSeq !== upperSeq ||
      BigInt(saved.cursor) > BigInt(cursor)
    )
      return;
    if (saved.cursor === cursor) return cursor;
    const page = await client.listMessageChanges(
      sessionId,
      {
        storeId,
        afterCursor: saved.cursor,
        upperCursor: cursor,
        upperSeq,
        previews: 'true',
        limit: 1,
      },
      { signal },
    );
    if (
      !signal.aborted &&
      this.cache.get(key) === saved &&
      page.storeId === storeId &&
      page.sessionId === sessionId &&
      page.highWaterSeq === upperSeq &&
      page.afterCursor === saved.cursor &&
      page.upperCursor === cursor &&
      page.nextCursor === cursor &&
      page.nextAfterSeq === null &&
      !page.messages.length &&
      !page.removedIds.length
    )
      return saved.cursor;
    return undefined;
  }

  complete(key: string, cursor: string, upperSeq: string, rows?: Message[]) {
    if (rows) this.cache.set(key, { cursor, upperSeq, rows });
    this.active = { key, cursor, upperSeq };
  }

  // Only an uninterrupted sequence of complete delta pages describes the whole active map.
  advance(
    key: string,
    page:
      | {
          afterCursor: string;
          nextCursor: string;
          highWaterSeq: string;
          nextAfterSeq: string | null;
        }
      | undefined,
    afterSeq?: string,
  ) {
    const active = this.active;
    this.active =
      active?.key === key &&
      page &&
      active.cursor === page.afterCursor &&
      page.nextAfterSeq === null &&
      (afterSeq ?? '0') === '0'
        ? { key, cursor: page.nextCursor, upperSeq: page.highWaterSeq, changed: true }
        : undefined;
  }

  hold(rows: ReadonlyMap<string, Message>) {
    const active = this.active;
    this.active = undefined;
    if (!active?.changed) return;
    const saved: Message[] = [];
    let remaining = MAX_RESUME_BYTES;
    for (const row of rows.values()) {
      remaining -= 16 + estimateNativeSnapshotBytes(row, remaining);
      if (remaining < 0) return;
      saved.push(row);
    }
    this.cache.set(active.key, { cursor: active.cursor, upperSeq: active.upperSeq, rows: saved });
  }

  append(baseline: HistoryBaselineRead, rows: Message[]) {
    const remaining = MAX_RESUME_BYTES - baseline.bytes;
    const bytes = estimateNativeSnapshotBytes(rows, remaining);
    if (bytes > remaining) return false;
    baseline.bytes += bytes;
    baseline.rows.push(...rows);
    return true;
  }

  async read(
    client: Pick<AgentClient, 'listMessageChanges'>,
    key: string,
    sessionId: string,
    storeId: string,
    upperSeq: string,
    proposal: { afterCursor: string; upperCursor: string },
    previews: boolean,
    signal: AbortSignal,
  ) {
    const saved = this.cache.get(key);
    if (
      !saved ||
      BigInt(proposal.afterCursor) > BigInt(proposal.upperCursor) ||
      BigInt(saved.cursor) > BigInt(proposal.afterCursor) ||
      BigInt(saved.upperSeq) > BigInt(upperSeq)
    )
      return;
    let cursor = saved.cursor;
    const updates = new Map<string, Message>();
    const removed = new Set<string>();
    // Dense or expired changes fall back to the ordinary adaptive paged reader.
    let pagesLeft = Math.max(1, Math.ceil(saved.rows.length / 200));
    let remainingBytes = MAX_RESUME_BYTES;
    while (cursor !== proposal.upperCursor) {
      if (!pagesLeft--) return;
      const page = await client.listMessageChanges(
        sessionId,
        {
          storeId,
          afterCursor: cursor,
          upperCursor: proposal.upperCursor,
          upperSeq,
          limit: 200,
          ...(previews ? { previews: 'true' } : {}),
        },
        { signal },
      );
      if (
        page.nextAfterSeq !== null ||
        page.highWaterSeq !== upperSeq ||
        page.afterCursor !== cursor ||
        page.upperCursor !== proposal.upperCursor ||
        BigInt(page.nextCursor) > BigInt(proposal.upperCursor) ||
        BigInt(page.nextCursor) <= BigInt(cursor)
      )
        return;
      remainingBytes -= estimateNativeSnapshotBytes(page, remainingBytes);
      if (remainingBytes < 0) return;
      for (const id of page.removedIds) {
        updates.delete(id);
        removed.add(id);
      }
      for (const row of page.messages) {
        removed.delete(row.id);
        updates.set(row.id, row);
      }
      cursor = page.nextCursor;
    }
    if (saved.cursor === cursor && saved.upperSeq !== upperSeq) return;
    const rows = new Map(saved.rows.map((row) => [row.id, row]));
    for (const id of removed) rows.delete(id);
    for (const [id, row] of updates) rows.set(id, structuredClone(row));
    const messages = [...updates.values()].sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1));
    return {
      rows,
      advanced: saved.cursor !== cursor,
      page: {
        messages,
        nextAfterSeq: null,
        highWaterSeq: upperSeq,
        changes: { ...proposal, nextCursor: cursor, removedIds: [...removed] },
      },
    };
  }
}
