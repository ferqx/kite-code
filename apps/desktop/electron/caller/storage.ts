import { ClientError } from '@kite-ai/client';
import type { StorageDeletion, StorageRequest, StorageTreePage } from '../../src/storage-usage';
import { deleteArchivedChat, readArchive } from './archive';
import type { NativeCaller } from './core';

export type ConfirmStorage = (
  kind: 'storage-chats' | 'storage-trees' | 'storage-linked-tree',
  labels: string[],
  treeScope?: string,
) => Promise<boolean>;
const previews = new WeakMap<
  NativeCaller,
  Map<
    string,
    {
      generation: number;
      storeId: string;
      row: StorageTreePage['rows'][number];
      notAfter: number;
    }
  >
>();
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
    const notAfter = Date.now();
    const tree = await inspect(request.commandId);
    const cache = previews.get(caller) ?? new Map();
    cache.delete(request.commandId);
    if (tree?.status === 'ready' && tree.fingerprint) {
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(request.commandId, { generation, storeId, row: tree, notAfter });
      previews.set(caller, cache);
    }
    return { kind: 'settings.storage.trees', storeId, rows: tree ? [tree] : [] };
  }
  if (!confirm || deleting.has(caller)) throw unavailable();
  deleting.add(caller);
  let holdsConfirmation = true;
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
      const deadlines = new Map<string, number>();
      let linked = false;
      const checkPermission = () => {
        check();
        if (!caller.client.serverInfo?.capabilities.includes('sessions')) throw unavailable();
      };
      for (const { id, fingerprint } of request.targets) {
        const saved = previews.get(caller)?.get(id);
        previews.get(caller)?.delete(id);
        const preview =
          saved &&
          saved.generation === generation &&
          saved.storeId === storeId &&
          saved.row.fingerprint === fingerprint &&
          Date.now() - saved.notAfter < 5000
            ? saved
            : undefined;
        deadlines.set(id, preview?.notAfter ?? Date.now());
        const tree = preview?.row ?? (await inspect(id));
        if (tree?.status === 'occupied') return reply('running');
        if (tree?.status !== 'ready' || tree.fingerprint !== fingerprint) throw unavailable();
        if (tree.title !== undefined) {
          if (request.targets.length !== 1 || !tree.title.trim()) throw unavailable();
          checkPermission();
          linked = true;
          labels.push(tree.title);
        } else {
          const name = tree.path.split(/[\\/]/).filter(Boolean).at(-1);
          if (!name) throw unavailable();
          labels.push(name);
        }
      }
      if (
        !(await confirm(
          linked ? 'storage-linked-tree' : 'storage-trees',
          labels,
          linked ? JSON.stringify([storeId, generation]) : undefined,
        ))
      )
        return reply('cancelled');
      // The modal is gone. The service now owns per-worktree exclusion.
      if (request.targets.length === 1) {
        deleting.delete(caller);
        holdsConfirmation = false;
      }
      for (const { id, fingerprint } of request.targets) {
        if (linked) checkPermission();
        else check();
        caller.emit({
          kind: 'settings.storage.removing',
          generation,
          expectedStoreId: storeId,
          commandId: id,
        });
        submitted = true;
        const result = (
          await worktree?.({
            operation: 'storageRemove',
            notAfter: deadlines.get(id),
            ...(linked ? { deleteLinkedSession: true as const } : {}),
            expectedStoreId: storeId,
            commandId: id,
            fingerprint,
          })
        )?.storage;
        check();
        if (!result || result.storeId !== storeId) return reply('unknown');
        if (result.rows[0]?.status === 'occupied') return reply('running');
        if (result.removed !== id)
          return reply(result.rows[0]?.status === 'unknown' ? 'unknown' : 'failed');
        if (linked) {
          if (!result.deletedSession) return reply('unknown');
          caller.acceptSessionDeletion(
            storeId,
            result.deletedSession.id,
            result.deletedSession.workspaceId,
          );
        }
        applied.push(id);
        submitted = false;
      }
    }
    return reply('applied');
  } catch {
    return reply(submitted ? 'unknown' : 'failed');
  } finally {
    if (holdsConfirmation) deleting.delete(caller);
  }
}
