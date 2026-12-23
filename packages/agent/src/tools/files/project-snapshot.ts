import { createHash } from 'node:crypto';

type RecordEntry = { stamp: string; hash: string; bytes: Uint8Array };
type Image = { key: string; entries: Map<string, RecordEntry> };

// One bounded host-only image. Never persist paths, tokens or file contents.
// A reader owns its candidate until the entire capture and close succeed.
let active: Image | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;
export function projectSnapshot(identity: unknown) {
  const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  const old = active?.key === key ? active.entries : undefined;
  const entries = new Map<string, RecordEntry>();
  const metrics = { scanned: 0, readFiles: 0, readBytes: 0, hits: 0, hitBytes: 0 };
  return {
    metrics,
    stamp(path: string) {
      return old?.get(path)?.stamp ?? '';
    },
    reuse(path: string, stamp: string, size: number) {
      const item = old?.get(path);
      if (!item || !stamp || item.stamp !== stamp || item.bytes.length !== size) return;
      if (createHash('sha256').update(item.bytes).digest('hex') !== item.hash)
        throw Error('project_snapshot_changed');
      entries.set(path, item);
      metrics.hits++;
      metrics.hitBytes += size;
      return { hash: item.hash, bytes: Buffer.from(item.bytes) };
    },
    record(path: string, stamp: string, hash: string, bytes: Uint8Array) {
      metrics.readFiles++;
      metrics.readBytes += bytes.length;
      if (stamp) entries.set(path, { stamp, hash, bytes: Buffer.from(bytes) });
    },
    commit() {
      if (expiry) clearTimeout(expiry);
      active = { key, entries };
      expiry = setTimeout(() => {
        active = undefined;
        expiry = undefined;
      }, 90000);
      expiry.unref();
    },
  };
}
export type ProjectSnapshot = ReturnType<typeof projectSnapshot>;
