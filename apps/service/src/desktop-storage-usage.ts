import { lstat, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentRuntime } from '@kite-ai/agent';
import {
  inspectWorktreeSource,
  type StartupWorktreeCleanup,
  sameWorktreePathIdentity,
  worktreePathIdentity,
} from '@kite-ai/agent/permissions/shell';
import type { StartupWorktreeAttempt } from '@kite-ai/agent/storage';
import { z } from 'zod';

export const storageUsagePath = '/internal/desktop/storage-usage';
export const storageUsageRequest = z.strictObject({
  expectedStoreId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
});
const bytes = z.number().int().nonnegative();
export const storageUsageResponse = z.strictObject({
  storeId: storageUsageRequest.shape.expectedStoreId,
  sizes: z.strictObject({ sessions: bytes, library: bytes, worktrees: bytes, other: bytes }),
  incompleteWorktrees: z.boolean().optional(),
});
type Reader = Pick<AgentRuntime, 'listOutputLibrary' | 'listStartupWorktrees'>;
type Scope = { expectedStoreId: string; subjectId: string };

async function libraryHashes(runtime: Reader, scope: Scope) {
  const hashes = new Set<string>();
  let before: [string, string, string] | undefined;
  do {
    const page = await runtime.listOutputLibrary({ ...scope, before, includeContentHash: true });
    if (page.storeId !== scope.expectedStoreId) throw Error('store_identity_mismatch');
    for (const item of page.items) {
      if (!item.contentHash) throw Error('storage_reference_unavailable');
      hashes.add(item.contentHash);
    }
    before = page.next;
  } while (before);
  return hashes;
}

// Use the original checkout, including dirty and active trees. Removal eligibility
// is independent of storage usage. Never follow a replacement at the same path.
function checkout(record: StartupWorktreeAttempt) {
  const saved = record.evidence as {
    allocation?: StartupWorktreeCleanup['allocation'];
    anchor?: ReturnType<typeof inspectWorktreeSource>;
    storageRemoved?: boolean;
  } | null;
  if (record.state !== 'accepted' || saved?.storageRemoved || !record.targetUri) return;
  const target = fileURLToPath(record.targetUri);
  const verify = () => {
    if (
      !record.identity ||
      !saved?.anchor ||
      !saved.allocation ||
      !sameWorktreePathIdentity(worktreePathIdentity(target), saved.allocation, false)
    )
      throw Error('worktree_target_changed');
    const current = inspectWorktreeSource(target);
    if (
      current.kind !== 'linked' ||
      current.rootIdentity.dev !== record.identity.dev ||
      current.rootIdentity.ino !== record.identity.ino ||
      !sameWorktreePathIdentity(current.rootIdentity, saved.allocation, false) ||
      !sameWorktreePathIdentity(current.commonIdentity, saved.anchor.commonIdentity, false)
    )
      throw Error('worktree_target_changed');
  };
  return { target, verify };
}

async function measure(root: string, runtime: Reader, scope: Scope) {
  const sizes = { sessions: 0, library: 0, worktrees: 0, other: 0 };
  const hashes = await libraryHashes(runtime, scope);
  const seen = new Set<string>();
  const visited = new Set<string>();
  async function scan(directory: string, tree: boolean, verify?: () => void) {
    const linked = new Set<string>();
    const directories = new Set<string>();
    let treeBytes = 0;
    const start = await lstat(directory, { bigint: true });
    if (!start.isDirectory()) throw Error('storage_unavailable');
    const pending = [directory];
    while (pending.length) {
      const path = pending.pop()!;
      const stat = await lstat(path, { bigint: true });
      if (!stat.isDirectory() || stat.dev !== start.dev) continue;
      const id = `${stat.dev}:${stat.ino}`;
      if (visited.has(id) || directories.has(id)) continue;
      directories.add(id);
      const dir = await opendir(path);
      const inspect = async (name: string) => {
        const child = join(path, name);
        const info = await lstat(child, { bigint: true }).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (!info || info.dev !== start.dev) return;
        if (info.isDirectory()) {
          pending.push(child);
          return;
        }
        if (!info.isFile()) return;
        if (info.nlink > 1n) {
          const key = `${info.dev}:${info.ino}`;
          if (seen.has(key) || linked.has(key)) return;
          linked.add(key);
        }
        const length = Number(info.size);
        if (tree) treeBytes += length;
        else if (path === root && /^core\.db(?:-wal|-shm|-journal)?$/.test(name))
          sizes.sessions += length;
        else if (/^[a-f0-9]{64}$/.test(name) && path === join(root, 'blobs', name.slice(0, 2))) {
          sizes[hashes.has(name) ? 'library' : 'sessions'] += length;
        } else sizes.other += length;
      };
      const batch: string[] = [];
      for await (const entry of dir) {
        if (entry.isSymbolicLink() || (tree && entry.name === '.git')) continue;
        batch.push(entry.name);
        if (batch.length === 32) await Promise.all(batch.splice(0).map(inspect));
      }
      await Promise.all(batch.map(inspect));
    }
    // Publish a checkout only after its final identity check. An incomplete
    // scan must not suppress links in another, independently verified tree.
    verify?.();
    for (const key of linked) seen.add(key);
    for (const key of directories) visited.add(key);
    sizes.worktrees += treeBytes;
  }
  await scan(root, false);
  let afterSeq = '0',
    incompleteWorktrees = false;
  for (;;) {
    const page = await runtime.listStartupWorktrees({ ...scope, afterSeq, limit: 100 });
    for (const record of page) {
      if (record.storeId !== scope.expectedStoreId || record.subjectId !== scope.subjectId)
        continue;
      try {
        const tree = checkout(record);
        if (!tree) continue;
        tree.verify();
        await scan(tree.target, true, tree.verify);
      } catch {
        incompleteWorktrees = true;
      }
    }
    if (page.length < 100) break;
    afterSeq = page.at(-1)!.seq;
  }
  return storageUsageResponse.parse({
    storeId: scope.expectedStoreId,
    sizes,
    ...(incompleteWorktrees ? { incompleteWorktrees } : {}),
  });
}
export function createStorageReader(root: string, runtime: Reader, subjectId: string) {
  let pending: { storeId: string; task: ReturnType<typeof measure> } | undefined;
  return (storeId: string) => {
    if (pending?.storeId === storeId) return pending.task;
    const task = measure(root, runtime, { expectedStoreId: storeId, subjectId }).finally(() => {
      if (pending?.task === task) pending = undefined;
    });
    pending = { storeId, task };
    return task;
  };
}
