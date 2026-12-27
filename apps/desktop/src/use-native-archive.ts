import { displayText } from '@kite-ai/ui/desktop/messages';
import { useEffect, useState } from 'react';
import { directorySessionError } from './desktop/shared';
import type { ArchivedChat, NativeSettingsRequestPort } from './native-bridge';

export type ArchiveScope = {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  revision?: number;
};

type Snapshot = { rows: ArchivedChat[]; revision: number; canDelete: boolean };

export function useNativeArchive({ bridge, generation, storeId, revision }: ArchiveScope) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [slow, setSlow] = useState(false);
  const [pending, setPending] = useState<{ id: string; action: 'restore' | 'delete' }>();
  const [error, setError] = useState<{ id: string; message: string }>();

  useEffect(() => {
    if (!storeId) return;
    let active = true;
    setFailed(false);
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), retry ? 0 : 250);
    async function load(expectedStoreId: string) {
      const rows: ArchivedChat[] = [];
      let offset = 0;
      let observed: number | undefined;
      while (active) {
        const result = await bridge.request({
          method: 'settings.archive.read',
          generation,
          expectedStoreId,
          offset,
          ...(observed !== undefined ? { revision: observed } : {}),
        });
        if (!active) return;
        if (
          !result ||
          !('kind' in result) ||
          result.kind !== 'settings.archive' ||
          !('storeId' in result) ||
          result.storeId !== expectedStoreId ||
          (revision !== undefined && result.revision < revision) ||
          (observed !== undefined && result.revision !== observed) ||
          (result.nextOffset !== undefined && result.nextOffset <= offset)
        )
          throw Error('archive_read_failed');
        observed = result.revision;
        rows.push(...result.rows);
        if (result.nextOffset === undefined) {
          rows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
          const next = { rows, revision: result.revision, canDelete: result.canDelete };
          setSnapshot((current) => (current && current.revision > next.revision ? current : next));
          return;
        }
        offset = result.nextOffset;
      }
    }
    void load(storeId)
      .catch(() => {
        if (active) setFailed(true);
      })
      .finally(() => clearTimeout(timer));
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [bridge, generation, storeId, revision, retry]);

  async function change(sessionId: string, action: 'restore' | 'delete') {
    if (!storeId || !snapshot || pending) return;
    setPending({ id: sessionId, action });
    setError(undefined);
    try {
      const reply = await bridge.request({
        method: action === 'delete' ? 'settings.archive.delete' : 'settings.archive.restore',
        generation,
        expectedStoreId: storeId,
        sessionId,
        revision: snapshot.revision,
      });
      if (
        !reply ||
        !('kind' in reply) ||
        !('storeId' in reply) ||
        reply.storeId !== storeId ||
        !('sessionId' in reply) ||
        reply.sessionId !== sessionId
      )
        throw Error('archive_result_unavailable');
      if (action === 'delete' && reply.kind === 'settings.archive.deletion') {
        if (reply.phase === 'cancelled') return;
        if (reply.phase === 'unknown') {
          setError({
            id: sessionId,
            message: displayText('activity', 'chatActionUnconfirmedCheckTheProjectSidebar'),
          });
          return;
        }
        setRetry((value) => value + 1);
      } else if (
        action !== 'restore' ||
        reply.kind !== 'settings.archive.restored' ||
        reply.revision !== snapshot.revision + 1
      )
        throw Error('archive_result_unavailable');
      const nextRevision =
        reply.kind === 'settings.archive.restored' ? reply.revision : snapshot.revision;
      setSnapshot((previous) =>
        previous && previous.revision <= nextRevision
          ? {
              ...previous,
              rows: previous.rows.filter((row) => row.id !== sessionId),
              revision: nextRevision,
            }
          : previous,
      );
    } catch (cause) {
      const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
      setError({
        id: sessionId,
        message:
          action === 'restore'
            ? displayText('common', 'archiveRestoreFailed')
            : directorySessionError(code),
      });
      setRetry((value) => value + 1);
    } finally {
      setPending(undefined);
    }
  }

  return {
    snapshot,
    failed: failed || !storeId,
    slow,
    error,
    pending,
    change,
    reload: () => setRetry((value) => value + 1),
  };
}
