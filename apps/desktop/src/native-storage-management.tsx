import {
  Button,
  ButtonSpinner,
  SettingsActionIcon,
  SettingsNavigationIcon,
  Spinner,
  useToastFeedback,
} from '@kite-ai/ui/desktop';
import { useLanguage, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useRef, useState } from 'react';
import type { StorageTree } from './storage-usage';
import { type ArchiveScope, useNativeArchive } from './use-native-archive';

type Props = ArchiveScope & { onBack?: () => void; onChange?: () => void };
type Item = {
  id: string;
  title: string;
  detail?: string;
  blocked?: boolean;
  checking?: boolean;
  fingerprint?: string;
};
type ListProps = Props & {
  kind: 'trees' | 'chats';
  items?: Item[];
  failed: boolean;
  reload: () => void;
  archiveRevision?: number;
};

function StorageList({
  kind,
  bridge,
  generation,
  storeId,
  items,
  failed,
  reload,
  onBack,
  onChange,
  archiveRevision,
}: ListProps) {
  const copy = useTranslation('common');
  const toast = useToastFeedback();
  const [selected, setSelected] = useState(new Set<string>());
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<'storageUnknown' | 'storageFailedDelete'>();
  const active = useRef(true);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    active.current = true;
    back.current?.focus({ preventScroll: true });
    return () => {
      active.current = false;
    };
  }, []);
  const chosen =
    items?.filter((item) => selected.has(item.id) && !item.blocked && !item.checking) ?? [];
  const refresh = () => {
    setSelected(new Set());
    setProblem(undefined);
    reload();
  };
  async function remove() {
    if (!storeId || !chosen.length || pending || failed || problem) return;
    setPending(true);
    try {
      const scope = { generation, expectedStoreId: storeId };
      const result = await bridge.request(
        kind === 'trees'
          ? {
              ...scope,
              method: 'settings.storage.deleteTrees',
              targets: chosen.map(({ id, fingerprint }) => ({ id, fingerprint: fingerprint! })),
            }
          : {
              ...scope,
              method: 'settings.storage.deleteChats',
              revision: archiveRevision!,
              targets: chosen.map(({ id }) => ({ id })),
            },
      );
      if (!active.current) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.storage.deletion' ||
        !('applied' in result) ||
        result.storeId !== storeId ||
        result.applied.some((id, index) => id !== chosen[index]?.id)
      )
        throw Error('storage_unknown');
      if (result.phase === 'cancelled') return;
      if (result.phase !== 'applied' || result.applied.length !== chosen.length) {
        setProblem(result.phase === 'failed' ? 'storageFailedDelete' : 'storageUnknown');
        if (result.applied.length) {
          setSelected(new Set());
          onChange?.();
          reload();
        }
        return;
      }
      toast?.(copy('storageDeleted', { count: result.applied.length }));
      onChange?.();
      refresh();
    } catch {
      if (active.current) setProblem('storageUnknown');
    } finally {
      if (active.current) setPending(false);
    }
  }
  const title = copy(kind === 'trees' ? 'storageTrees' : 'storageChats');
  return (
    <section className="storage-management" aria-label={title} aria-busy={pending}>
      <div className="storage-actions">
        {onBack && (
          <Button ref={back} variant="ghost" size="sm" onClick={onBack} disabled={pending}>
            <SettingsNavigationIcon name="back" />
            {copy('storage')}
          </Button>
        )}
        <h3>{title}</h3>
        <Button
          variant="ghost"
          size="icon"
          aria-label={copy('storageRefresh')}
          onClick={refresh}
          disabled={pending}
        >
          <SettingsActionIcon name="refresh" />
        </Button>
      </div>
      {(failed || problem) && <p role="alert">{copy(problem ?? 'storageLoadFailed')}</p>}
      {!items && !failed && <Spinner />}
      {items?.length === 0 && !failed && (
        <p role="status">{copy(kind === 'trees' ? 'storageNoTrees' : 'noArchivedChats')}</p>
      )}
      {items?.map(({ id, title, detail, blocked, checking }) => (
        <label key={id}>
          <input
            type="checkbox"
            checked={selected.has(id)}
            disabled={
              pending ||
              failed ||
              !!problem ||
              blocked ||
              checking ||
              (!selected.has(id) && chosen.length >= 50)
            }
            onChange={(e) => {
              const next = new Set(selected);
              if (e.target.checked) next.add(id);
              else next.delete(id);
              setSelected(next);
            }}
          />
          <span>
            <bdi>{title}</bdi>
            {detail && <small>{detail}</small>}
          </span>
          {checking && <Spinner />}
        </label>
      ))}
      {!!items?.length && (
        <div className="storage-actions storage-footer">
          <span aria-live="polite">
            {chosen.length >= 50
              ? copy('storageLimit')
              : copy('storageSelected', { count: chosen.length })}
          </span>
          <Button
            variant="destructive"
            size="sm"
            disabled={pending || failed || !!problem || !chosen.length}
            onClick={remove}
          >
            <ButtonSpinner active={pending} />
            {copy('storageDelete')}
          </Button>
        </div>
      )}
    </section>
  );
}

export function StorageChats(props: Props) {
  const { snapshot, failed, reload } = useNativeArchive(props);
  const locale = useLanguage();
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  return (
    <StorageList
      {...props}
      key={snapshot?.revision}
      kind="chats"
      failed={failed}
      archiveRevision={snapshot?.revision}
      reload={reload}
      items={snapshot?.rows.map(({ id, title, project, updatedAt }) => ({
        id,
        title: title || id,
        detail: updatedAt ? `${project} · ${date.format(updatedAt)}` : project,
        blocked:
          !snapshot.canDelete ||
          (props.revision !== undefined && snapshot.revision < props.revision),
      }))}
    />
  );
}

export function StorageTrees(props: Omit<ArchiveScope, 'revision'>) {
  const { bridge, generation, storeId } = props;
  const copy = useTranslation('common');
  const [rows, setRows] = useState<StorageTree[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly reopens the same list.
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
        for (const row of page.rows) byId.set(row.commandId, { ...row, status: 'checking' });
        if (!page.next) break;
        if (BigInt(page.next) <= BigInt(afterSeq)) throw Error('storage_unavailable');
        afterSeq = page.next;
      }
      if (!active) return;
      setRows([...byId.values()]);
      for (const [commandId, row] of byId) {
        if (!active) return;
        try {
          const result = await bridge.request({
            method: 'settings.storage.inspect',
            ...scope,
            commandId,
          });
          if (
            !result ||
            !('kind' in result) ||
            result.kind !== 'settings.storage.trees' ||
            !('rows' in result) ||
            result.storeId !== storeId
          )
            throw Error('storage_unavailable');
          const checked = result.rows[0];
          if (!checked) byId.delete(commandId);
          else if (checked.commandId !== commandId || checked.path !== row.path)
            throw Error('storage_changed');
          else byId.set(commandId, checked);
        } catch {
          byId.set(commandId, { ...row, status: 'unavailable' });
        }
        if (active) setRows([...byId.values()]);
      }
    }
    void load().catch(() => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [bridge, generation, storeId, retry]);
  const reasons = {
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
      kind="trees"
      failed={failed}
      reload={() => {
        setRows(undefined);
        setFailed(false);
        setRetry((n) => n + 1);
      }}
      items={rows?.map((r) => ({
        id: r.commandId,
        title: r.path,
        detail: reasons[r.status],
        blocked: r.status !== 'ready' || !r.fingerprint,
        checking: r.status === 'checking',
        fingerprint: r.fingerprint,
      }))}
    />
  );
}
