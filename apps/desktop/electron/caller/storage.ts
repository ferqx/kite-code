import { ClientError } from '@kite-ai/client';
import type { StorageDeletion, StorageRequest, StorageTreePage } from '../../src/storage-usage';
import { deleteArchivedChat, readArchive } from './archive';
import type { NativeCaller } from './core';

export type ConfirmStorage = (
  kind: 'storage-chats' | 'storage-trees',
  labels: string[],
) => Promise<boolean>;
const deleting = new WeakSet<NativeCaller>();
const unavailable = () => new ClientError('storage_selection_changed');

export async function manageStorage(
  caller: NativeCaller,
  request: StorageRequest,
  checkSender: () => void,
  confirm?: ConfirmStorage,
): Promise<StorageTreePage | StorageDeletion> {
  const { expectedStoreId: storeId, generation } = request;
  function check() {
    checkSender();
    caller.assertGeneration(generation);
    if (caller.client.serverInfo?.storeId !== storeId) throw unavailable();
  }
  check();
  const worktree = caller.startupWorktree;
  async function inspect(commandId: string) {
    check();
    const page = (
      await worktree?.({ operation: 'storageInspect', expectedStoreId: storeId, commandId })
    )?.storage;
    check();
    if (!page || page.storeId !== storeId) throw unavailable();
    if (page.removed === commandId) return;
    if (page.rows.length !== 1 || page.rows[0]?.commandId !== commandId) throw unavailable();
    return page.rows[0];
  }
  if (request.method === 'settings.storage.trees') {
    const page = (
      await worktree?.({
        operation: 'storageList',
        expectedStoreId: storeId,
        afterSeq: request.afterSeq,
      })
    )?.storage;
    check();
    if (!page || page.storeId !== storeId) throw unavailable();
    return {
      kind: 'settings.storage.trees',
      storeId,
      rows: page.rows,
      ...(page.next ? { next: page.next } : {}),
    };
  }
  if (request.method === 'settings.storage.inspect') {
    const tree = await inspect(request.commandId);
    return { kind: 'settings.storage.trees', storeId, rows: tree ? [tree] : [] };
  }
  if (!confirm || deleting.has(caller)) throw unavailable();
  deleting.add(caller);
  const applied: string[] = [];
  const reply = (phase: StorageDeletion['phase']): StorageDeletion => ({
    kind: 'settings.storage.deletion',
    storeId,
    phase,
    applied,
  });
  let submitted = false;
  try {
    if (request.method === 'settings.storage.deleteChats') {
      const titles = new Map<string, string>();
      let offset: number | undefined = 0;
      do {
        const page: Awaited<ReturnType<typeof readArchive>> = await readArchive.call(caller, {
          method: 'settings.archive.read' as const,
          generation,
          expectedStoreId: storeId,
          offset,
          ...(offset ? { revision: request.revision } : {}),
        });
        check();
        if (!page.canDelete || page.revision !== request.revision) throw unavailable();
        for (const chat of page.rows) titles.set(chat.id, chat.title.trim() || chat.id);
        offset = page.nextOffset;
      } while (offset !== undefined && !request.targets.every((t) => titles.has(t.id)));
      const labels = request.targets.map(({ id }) => {
        const title = titles.get(id);
        if (!title) throw unavailable();
        return title;
      });
      if (!(await confirm('storage-chats', labels))) return reply('cancelled');
      for (const { id } of request.targets) {
        check();
        const result = await deleteArchivedChat(
          caller,
          {
            method: 'settings.archive.delete',
            generation,
            expectedStoreId: storeId,
            sessionId: id,
            revision: request.revision,
          },
          async (label) => {
            check();
            const original = titles.get(id)!;
            if (label !== (original.length > 256 ? `${original.slice(0, 255)}…` : original))
              throw unavailable();
            submitted = true;
            return true;
          },
        );
        if (result.phase !== 'applied') return reply(result.phase);
        applied.push(id);
        submitted = false;
      }
    } else {
      const labels: string[] = [];
      for (const { id, fingerprint } of request.targets) {
        const tree = await inspect(id);
        if (tree?.status !== 'ready' || tree.fingerprint !== fingerprint) throw unavailable();
        labels.push(tree.path);
      }
      if (!(await confirm('storage-trees', labels))) return reply('cancelled');
      for (const { id, fingerprint } of request.targets) {
        check();
        submitted = true;
        const result = (
          await worktree?.({
            operation: 'storageRemove',
            expectedStoreId: storeId,
            commandId: id,
            fingerprint,
          })
        )?.storage;
        check();
        if (!result || result.storeId !== storeId) return reply('unknown');
        if (result.removed !== id)
          return reply(result.rows[0]?.status === 'unknown' ? 'unknown' : 'failed');
        applied.push(id);
        submitted = false;
      }
    }
    return reply('applied');
  } catch {
    return reply(submitted ? 'unknown' : 'failed');
  } finally {
    deleting.delete(caller);
  }
}
