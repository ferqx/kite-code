import { lstat, opendir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { StorageUsage } from '../src/storage-usage';

function group(name: string) {
  if (/^core\.db(?:-wal|-shm|-journal)?$/.test(name)) return 'database';
  if (name === 'blobs') return 'blobs';
  if (name === 'desktop-private') return 'desktop';
  return 'other';
}

async function measure(root: string): Promise<Omit<StorageUsage, 'kind' | 'storeId'>> {
  const sizes = { database: 0, blobs: 0, desktop: 0, other: 0 };
  const profile = await lstat(root);
  if (!profile.isDirectory()) throw Error('storage_unavailable');
  async function visit(path: string, category?: keyof typeof sizes) {
    for await (const entry of await opendir(path)) {
      const child = join(path, entry.name);
      const bucket = category ?? group(entry.name);
      try {
        const info = await lstat(child);
        if (info.dev !== profile.dev) continue;
        if (info.isDirectory()) await visit(child, bucket);
        else if (info.isFile()) sizes[bucket] += info.size;
      } catch (error) {
        // SQLite journals and temporary files may disappear during enumeration.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  await visit(root);
  const { blocks, bsize, bfree, bavail } = await statfs(root);
  if (!(blocks > 0 && bsize > 0 && blocks >= bfree && bfree >= bavail && bavail >= 0))
    throw Error('storage_unavailable');
  return { capacity: blocks * bsize, free: bfree * bsize, available: bavail * bsize, sizes };
}

export function createStorageReader(root: string) {
  let pending: ReturnType<typeof measure> | undefined;
  return () => {
    pending ??= measure(root).finally(() => {
      pending = undefined;
    });
    return pending;
  };
}
