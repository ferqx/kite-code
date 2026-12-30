import { SettingsActionIcon, SettingsIconButton, useToastFeedback } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { isProjectlessWorkspace } from './native-projectless';
import { NativeSettingsListRow } from './native-settings-list-row';
import type { StorageTree } from './storage-usage';

type Props = { bridge: NativeSettingsRequestPort; generation: number; storeId?: string };
type Item = {
  id: string;
  title: string;
  path: string;
  project: string;
  workspaceId: string;
  detail?: string;
  source: StorageTree;
  removing: boolean;
};
type ListProps = Props & {
  onRemoved: (id: string) => void;
  items?: Item[];
  loading: boolean;
  failed: boolean;
  reload: () => void;
};

function StorageList({
  bridge,
  generation,
  storeId,
  items,
  loading,
  failed,
  reload,
  onRemoved,
}: ListProps) {
  const copy = useTranslation('common');
  const toast = useToastFeedback();
  const inFlight = useRef(new Set<string>());
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());
  const pending = pendingIds.size > 0 || !!items?.some((item) => item.removing);
  const [problem, setProblem] = useState<'storageUnknown' | 'storageFailedDelete'>();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(
    () =>
      bridge.watch?.((event) => {
        if (
          event.kind !== 'settings.storage.removing' ||
          event.generation !== generation ||
          event.expectedStoreId !== storeId ||
          !inFlight.current.has(event.commandId)
        )
          return;
        setPendingIds((ids) => new Set(ids).add(event.commandId));
      }),
    [bridge, generation, storeId],
  );
  const refresh = () => {
    setProblem(undefined);
    reload();
  };
  async function remove(tree: Item) {
    if (!storeId || inFlight.current.has(tree.id) || tree.removing) return;
    setProblem(undefined);
    inFlight.current.add(tree.id);
    try {
      const verified = await inspectTree(
        bridge,
        { generation, expectedStoreId: storeId },
        tree.source,
      );
      if (!active.current) return;
      if (!verified) return onRemoved(tree.id);
      if (verified.status === 'occupied') return toast?.(copy('storageRunning'));
      if (verified.status !== 'ready' || !verified.fingerprint) {
        setProblem(verified.status === 'unknown' ? 'storageUnknown' : 'storageFailedDelete');
        return;
      }
      const fingerprint = verified.fingerprint;
      const result = await bridge.request({
        generation,
        expectedStoreId: storeId,
        method: 'settings.storage.deleteTrees',
        targets: [{ id: tree.id, fingerprint }],
      });
      if (!active.current) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.storage.deletion' ||
        !('applied' in result) ||
        result.storeId !== storeId ||
        result.applied.some((id, index) => index !== 0 || id !== tree.id)
      )
        throw Error('storage_unknown');
      if (result.phase === 'cancelled') return;
      if (result.phase === 'running') return toast?.(copy('storageRunning'));
      if (result.phase !== 'applied' || result.applied.length !== 1) {
        setProblem(result.phase === 'failed' ? 'storageFailedDelete' : 'storageUnknown');
        if (result.applied.length) reload();
        return;
      }
      onRemoved(tree.id);
    } catch {
      if (active.current) setProblem('storageUnknown');
    } finally {
      inFlight.current.delete(tree.id);
      if (active.current)
        setPendingIds((ids) => {
          const next = new Set(ids);
          next.delete(tree.id);
          return next;
        });
    }
  }
  const title = copy('storageTrees');
  const groups = new Map<string, Item[]>();
  for (const item of items ?? []) {
    const group = groups.get(item.workspaceId);
    if (group) group.push(item);
    else groups.set(item.workspaceId, [item]);
  }
  const unknown = groups.get('');
  if (unknown) {
    groups.delete('');
    groups.set('', unknown);
  }
  return (
    <section
      className="storage-management catalogue-settings"
      aria-label={title}
      aria-busy={loading || pending}
    >
      <div className="storage-actions">
        <h3>{title}</h3>
        <SettingsIconButton
          icon="refresh"
          label={copy('storageRefresh')}
          onClick={refresh}
          busy={loading}
          disabled={pending}
        />
      </div>
      {(failed || problem) && <p role="alert">{copy(problem ?? 'storageLoadFailed')}</p>}
      {items?.length === 0 && !failed && <p role="status">{copy('storageNoTrees')}</p>}
      {[...groups].map(([id, entries]) => (
        <details key={id} className="tree-project" open>
          <summary>
            <span>{entries[0]!.project}</span>
            <span>{copy('storageTreeCount', { count: entries.length })}</span>
            <SettingsActionIcon name="expand" />
          </summary>
          <ul className="provider-instance-list" aria-label={entries[0]!.project}>
            {entries.map((item) => (
              <NativeSettingsListRow
                key={item.id}
                label={item.title}
                title={item.title}
                selected={false}
                metadata={
                  <>
                    <bdi className="tree-path" title={item.path}>
                      {item.path}
                    </bdi>
                    {item.detail && <span>{item.detail}</span>}
                  </>
                }
                status={null}
                actions={
                  <SettingsIconButton
                    icon="remove"
                    title={copy('delete')}
                    label={`${copy('delete')} · ${item.path}`}
                    busy={item.removing || pendingIds.has(item.id)}
                    onClick={() => void remove(item)}
                  />
                }
              />
            ))}
          </ul>
        </details>
      ))}
    </section>
  );
}

async function inspectTree(
  bridge: NativeSettingsRequestPort,
  scope: { generation: number; expectedStoreId: string },
  row: StorageTree,
): Promise<StorageTree | undefined> {
  try {
    const result = await bridge.request({
      method: 'settings.storage.inspect',
      ...scope,
      commandId: row.commandId,
    });
    if (
      !result ||
      !('kind' in result) ||
      result.kind !== 'settings.storage.trees' ||
      !('rows' in result) ||
      result.storeId !== scope.expectedStoreId
    )
      throw Error('storage_unavailable');
    const checked = result.rows[0];
    if (!checked) return;
    if (checked.commandId !== row.commandId || checked.path !== row.path)
      throw Error('storage_changed');
    return { ...row, status: checked.status, fingerprint: checked.fingerprint };
  } catch {
    return { ...row, status: row.status === 'removing' ? 'unknown' : 'unavailable' };
  }
}

export function StorageTrees(props: Props) {
  const { bridge, generation, storeId } = props;
  const copy = useTranslation('common');
  const [rows, setRows] = useState<StorageTree[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly reloads the inventory.
  useEffect(() => {
    let active = true;
    async function load() {
      if (!storeId) throw Error('storage_unavailable');
      const scope = { generation, expectedStoreId: storeId };
      const byId = new Map<string, StorageTree>();
      let afterSeq = '0';
      while (active) {
        const page = await bridge.request({ method: 'settings.storage.trees', ...scope, afterSeq });
        if (
          !page ||
          !('kind' in page) ||
          page.kind !== 'settings.storage.trees' ||
          !('rows' in page) ||
          page.storeId !== storeId
        )
          throw Error('storage_unavailable');
        for (const row of page.rows) byId.set(row.commandId, row);
        if (!page.next) break;
        const disk = afterSeq.startsWith('disk-');
        if (
          page.next.startsWith('disk-')
            ? disk && Number(page.next.slice(5)) <= Number(afterSeq.slice(5))
            : disk || BigInt(page.next) <= BigInt(afterSeq)
        )
          throw Error('storage_unavailable');
        afterSeq = page.next;
      }
      if (!active) return;
      setRows([...byId.values()]);
      setLoading(false);
    }
    void load().catch(() => {
      if (active) {
        setFailed(true);
        setLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [bridge, generation, storeId, retry]);
  // Observe existing operations only. Closing settings never cancels or resubmits a removal.
  useEffect(() => {
    const pending = rows?.filter((row) => row.status === 'removing');
    if (!storeId || !pending?.length) return;
    let active = true;
    const timer = setTimeout(async () => {
      const updates = new Map<string, StorageTree | undefined>();
      for (const row of pending) {
        if (!active) return;
        updates.set(
          row.commandId,
          await inspectTree(bridge, { generation, expectedStoreId: storeId }, row),
        );
      }
      if (active)
        setRows((current) =>
          current?.flatMap((row) =>
            row.status === 'removing' && updates.has(row.commandId)
              ? (updates.get(row.commandId) ?? [])
              : row,
          ),
        );
    }, 750);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [bridge, generation, storeId, rows]);
  const reasons = {
    unmanaged: undefined,
    removing: undefined,
    occupied: copy('storageOccupied'),
    dirty: copy('storageDirty'),
    unavailable: copy('storageUnavailable'),
    unknown: copy('storageUnknown'),
    ready: undefined,
    checking: undefined,
  };
  return (
    <StorageList
      {...props}
      onRemoved={(id) => setRows((current) => current?.filter((row) => row.commandId !== id))}
      failed={failed}
      loading={loading}
      reload={() => {
        setLoading(true);
        setFailed(false);
        setRetry((n) => n + 1);
      }}
      items={rows?.map((r) => {
        const project =
          r.workspaceId && !isProjectlessWorkspace(r.workspaceId) ? r.project?.trim() : undefined;
        return {
          id: r.commandId,
          path: r.path,
          workspaceId: project ? r.workspaceId! : '',
          project: project || copy('storageUnknownProject'),
          title: r.title?.trim() || r.path.split(/[\\/]/).filter(Boolean).at(-1) || r.path,
          detail: reasons[r.status],
          source: r,
          removing: r.status === 'removing',
        };
      })}
    />
  );
}
