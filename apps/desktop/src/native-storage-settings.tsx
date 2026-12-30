import { Button, ButtonSpinner, SettingsActionIcon } from '@kite-ai/ui/desktop';
import { useLanguage, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { NativeSettingsHeading } from './native-settings-heading';
import { type StorageUsage, storageGroups } from './storage-usage';
import './native-storage-settings.css';

function useStorageFormat() {
  const locale = useLanguage();
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  function share(bytes: number, total: number) {
    if (!total) return '—';
    const ratio = bytes / total;
    if (ratio > 0 && ratio < 0.001) return `<${percent.format(0.001)}`;
    if (ratio < 1 && ratio > 0.999) return `>${percent.format(0.999)}`;
    return percent.format(ratio);
  }
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  function size(bytes: number) {
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
    let index = 0;
    while (bytes >= 1024 && index < units.length - 1) {
      bytes /= 1024;
      index++;
    }
    return `${number.format(bytes)} ${units[index]}`;
  }
  return { size, share };
}

export function NativeStorageSettings({
  bridge,
  generation,
  storeId,
  onArchive,
  onWorktrees,
  usage,
  onUsage,
}: {
  usage?: StorageUsage;
  onUsage: (usage: StorageUsage) => void;
  onWorktrees: () => void;
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  onArchive: () => void;
}) {
  const copy = useTranslation('common');
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const current = useRef(0);
  const refresh = useCallback(async () => {
    if (!storeId) {
      setStatus('error');
      return;
    }
    const id = ++current.current;
    setStatus('loading');
    try {
      const result = await bridge.request({
        method: 'settings.storage.read',
        generation,
        expectedStoreId: storeId,
      });
      if (id !== current.current) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.storage' ||
        !('sizes' in result) ||
        result.storeId !== storeId
      )
        throw Error('storage_unavailable');
      onUsage(result);
      setStatus('ready');
    } catch {
      if (id === current.current) setStatus('error');
    }
  }, [bridge, generation, storeId, onUsage]);
  useEffect(() => {
    void refresh();
    return () => {
      current.current++;
    };
  }, [refresh]);
  const labels = {
    sessions: copy('storageSessions'),
    library: copy('storageLibrary'),
    worktrees: copy('storageWorktrees'),
    other: copy('storageOther'),
  };
  const { size, share } = useStorageFormat();
  const total = usage ? storageGroups.reduce((sum, key) => sum + usage.sizes[key], 0) : 0;
  return (
    <section className="settings-storage" aria-busy={status === 'loading'}>
      <NativeSettingsHeading title={copy('storage')} />
      <div className="storage-total">
        <h3>{copy('storageLocal')}</h3>
        {status === 'error' && <span role="alert">{copy('storageFailed')}</span>}
        <strong>{usage ? size(total) : '—'}</strong>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={status === 'loading'}
          onClick={refresh}
          aria-label={copy('storageRefresh')}
          title={copy('storageRefresh')}
        >
          {status === 'loading' ? <ButtonSpinner active /> : <SettingsActionIcon name="refresh" />}
        </Button>
      </div>
      <div className="storage-bar" data-empty={!total || undefined} aria-hidden="true">
        {storageGroups.map((key) => (
          <span
            key={key}
            style={{
              flex: usage?.sizes[key] ?? 0,
              display: usage?.sizes[key] ? 'block' : 'none',
              color: `var(--storage-${key})`,
            }}
          />
        ))}
      </div>
      <dl className="storage-legend">
        {storageGroups.map((key) => (
          <div key={key}>
            <dt>
              <i aria-hidden="true" style={{ backgroundColor: `var(--storage-${key})` }} />
              {labels[key]}
            </dt>
            <dd>
              {usage ? size(usage.sizes[key]) : '—'}
              <span>{usage ? share(usage.sizes[key], total) : '—'}</span>
            </dd>
          </div>
        ))}
      </dl>
      {usage?.incompleteWorktrees && <p role="status">{copy('storageIncomplete')}</p>}
      <div className="general-settings storage-entries">
        {(['storageChats', 'storageTrees'] as const).map((kind) => (
          <div key={kind} className="settings-row storage-entry">
            <span>
              <strong>{copy(kind)}</strong>
            </span>
            <Button
              variant="outline"
              size="sm"
              aria-label={`${copy('storageManage')} · ${copy(kind)}`}
              data-manage={kind}
              onClick={kind === 'storageChats' ? onArchive : onWorktrees}
            >
              {copy('storageManage')}
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}
