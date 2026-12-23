import { createHash } from 'node:crypto';
import type { WorkspaceFileIo } from '../files-io';

type RecordEntry = { stamp: string; hash: string; bytes: Uint8Array };

type Listing = { stamp: string; items: ReturnType<WorkspaceFileIo['listAt']> };
type Image = { key: string; entries: Map<string, RecordEntry>; listings: Map<string, Listing> };

// One bounded host-only image. Never persist paths, tokens or file contents.
// A reader owns its candidate until the entire capture and close succeed.
let active: Image | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;
export function projectSnapshot(identity: unknown) {
  const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  const old = active?.key === key ? active.entries : undefined;
  const entries = new Map<string, RecordEntry>();
  const previous = active?.key === key ? active.listings : undefined;
  const listings = new Map<string, Listing>();
  const metrics = { scanned: 0, indexed: 0, readFiles: 0, readBytes: 0, hits: 0, hitBytes: 0 };
  return {
    metrics,
    key,
    directory(path: string, io: WorkspaceFileIo, parent: number) {
      const cached = listings.get(path) ?? previous?.get(path);
      const result = io.projectDirectory?.(parent, cached?.stamp ?? '');
      if (result && !result.entries) {
        if (!cached || cached.stamp !== result.stamp) throw Error('project_index_changed');
        metrics.indexed += cached.items.length;
        listings.set(path, cached);
        return cached.items;
      }
      const items = result?.entries ?? io.listAt(parent);
      metrics.scanned += items.length;
      if (result) listings.set(path, { stamp: result.stamp, items });
      return items;
    },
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
      active = { key, entries, listings };
      expiry = setTimeout(() => {
        active = undefined;
        expiry = undefined;
      }, 90000);
      expiry.unref();
    },
  };
}
export type ProjectSnapshot = ReturnType<typeof projectSnapshot>;
