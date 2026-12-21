import type { Message } from '@kite-ai/client';
import type { NativeBridge } from './native-bridge';
import { mergeNativeHistoryRows, readNativeHistoryChangeBatch } from './native-history-pages';
import { nativeReadDeadline } from './native-read-deadline';

// Read-only overlay. It cannot advance the durable baseline or authorize actions.
// Stop at a single complete page per batch. A large gap belongs to normal recovery.
type Scope = { sessionId: string; storeId: string; generation: number };
export class NativeHistoryTail {
  private readonly bridge: NativeBridge;
  private readonly scope: Scope;
  private cursor: string;
  private readonly changed: () => void;
  private readId?: string;
  private floor?: string;
  confirmOpening(cursor: string) {
    this.floor = cursor;
  }
  private readonly updates = new Map<string, Message>();
  private readonly removed = new Set<string>();
  private wanted: string;
  private busy = false;
  private stopped = false;
  constructor(bridge: NativeBridge, scope: Scope, cursor: string, changed: () => void) {
    this.bridge = bridge;
    this.scope = scope;
    this.cursor = cursor;
    this.changed = changed;
    this.wanted = cursor;
  }
  close() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.readId)
      void this.bridge
        .request({
          method: 'messages.close',
          generation: this.scope.generation,
          readId: this.readId,
        })
        .catch(() => {});
  }
  advance(cursor?: string) {
    if (this.stopped || !cursor || BigInt(cursor) <= BigInt(this.wanted)) return;
    this.wanted = cursor;
    if (!this.busy) void this.read();
  }
  private async read() {
    this.busy = true;
    const readId = crypto.randomUUID();
    this.readId = readId;
    const { sessionId, generation, storeId } = this.scope;
    try {
      while (!this.stopped && this.cursor !== this.wanted) {
        const afterCursor = this.cursor,
          upperCursor = this.wanted;
        const batch = await readNativeHistoryChangeBatch({
          sessionId,
          afterCursor,
          upperCursor,
          readPage: async (afterSeq) => {
            if (afterSeq !== '0' || this.stopped) return;
            const page = await nativeReadDeadline(
              this.bridge.request({
                method: 'messages',
                sessionId,
                generation,
                expectedStoreId: storeId,
                readId,
                afterSeq,
                limit: 200,
                previews: true,
                changes: { afterCursor, upperCursor },
              }),
            );
            return page && 'messages' in page ? page : undefined;
          },
        });
        if (
          !batch ||
          this.stopped ||
          this.updates.size + this.removed.size + batch.updates.size + batch.removed.size > 400
        )
          break;
        for (const id of batch.removed) {
          this.updates.delete(id);
          this.removed.add(id);
        }
        for (const [id, message] of batch.updates) {
          this.removed.delete(id);
          this.updates.set(id, message);
        }
        this.cursor = batch.nextCursor;
        this.changed();
      }
    } catch {
      // The authoritative reader handles cursor expiration, errors and retries.
      this.stopped = true;
    } finally {
      this.busy = false;
      this.readId = undefined;
      void this.bridge.request({ method: 'messages.close', generation, readId }).catch(() => {});
    }
  }
  project(rows: Message[], covered?: string) {
    if (
      (this.floor && BigInt(this.floor) > BigInt(this.cursor)) ||
      (covered && BigInt(covered) >= BigInt(this.cursor)) ||
      (!this.updates.size && !this.removed.size)
    )
      return rows;
    const first = rows[0];
    if (!first) return rows;
    try {
      return mergeNativeHistoryRows(
        rows,
        [...this.updates.values()].filter((row) => BigInt(row.seq) >= BigInt(first.seq)),
        this.removed,
        undefined,
        (row) => row,
      ).messages;
    } catch {
      return rows;
    }
  }
}
