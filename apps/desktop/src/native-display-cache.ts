import { estimateNativeSnapshotBytes } from './native-history-cache';

const MAX_ENTRY_BYTES = 4 * 1024 * 1024;

/** Public presentation facts are immutable JSON. Compare without copying large bodies. */
export function sameNativeDisplayValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        sameNativeDisplayValue(
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key],
        ),
    )
  );
}

/** Bounded display facts only; a hit never grants fresh read or write eligibility. */
export class NativeDisplayCache<T> {
  private entries = new Map<string, { value: T; bytes: number }>();
  private bytes = 0;

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T) {
    const previous = this.entries.get(key);
    if (previous) this.bytes -= previous.bytes;
    this.entries.delete(key);
    const keyBytes = key.length * 2;
    const bytes = keyBytes + estimateNativeSnapshotBytes(value, MAX_ENTRY_BYTES - keyBytes);
    if (bytes > MAX_ENTRY_BYTES) return;
    this.entries.set(key, { value, bytes });
    this.bytes += bytes;
    while (this.entries.size > 12 || this.bytes > 16 * 1024 * 1024) {
      const oldest = this.entries.keys().next().value!;
      this.bytes -= this.entries.get(oldest)!.bytes;
      this.entries.delete(oldest);
    }
  }

  delete(key: string) {
    const previous = this.entries.get(key);
    if (previous) this.bytes -= previous.bytes;
    this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
    this.bytes = 0;
  }
}
