import { estimateSnapshotBytes, type Message } from '@kite-ai/client';
import type { ConversationHistoryStart } from '@kite-ai/ui/desktop';

const MAX_ENTRIES = 12;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;

export type NativeHistoryReading = {
  messages: Message[];
  historyStart?: ConversationHistoryStart;
};

/** Inactive, published data only. Taking an entry transfers ownership to the active view. */
export class NativeHistoryCache {
  private entries = new Map<
    string,
    { storeId: string; reading: NativeHistoryReading; bytes: number }
  >();
  private snapshotBytes = new WeakMap<Message[], number>();
  private bytes = 0;

  private key(storeId: string, sessionId: string) {
    return JSON.stringify([storeId, sessionId]);
  }

  take(storeId: string, sessionId: string): NativeHistoryReading | undefined {
    return this.remove(this.key(storeId, sessionId))?.reading;
  }

  private remove(key: string) {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.bytes -= entry.bytes;
    }
    return entry;
  }

  save(storeId: string, sessionId: string, reading: NativeHistoryReading) {
    const key = this.key(storeId, sessionId);
    this.remove(key);
    // The history reader replaces snapshots and rows on every published change.
    // Returning the same snapshot to the cache does not require another scan.
    const { messages } = reading;
    let payloadBytes = this.snapshotBytes.get(messages);
    if (payloadBytes === undefined) {
      payloadBytes = estimateNativeSnapshotBytes(messages);
      this.snapshotBytes.set(messages, payloadBytes);
    }
    const bytes = payloadBytes + key.length * 2;
    if (bytes > MAX_ENTRY_BYTES) return;
    this.entries.set(key, { storeId, reading, bytes });
    this.bytes += bytes;
    while (this.entries.size > MAX_ENTRIES || this.bytes > MAX_BYTES)
      this.remove(this.entries.keys().next().value!);
  }

  evictStore(storeId: string) {
    for (const [key, entry] of this.entries) if (entry.storeId === storeId) this.remove(key);
  }

  clear() {
    this.entries.clear();
    this.snapshotBytes = new WeakMap();
    this.bytes = 0;
  }
}

export function estimateNativeSnapshotBytes(value: unknown, limit = MAX_ENTRY_BYTES) {
  return estimateSnapshotBytes(value, limit);
}
