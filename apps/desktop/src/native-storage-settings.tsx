import { Button, ButtonSpinner, SettingsActionIcon } from '@kite-ai/ui/desktop';
import { useLanguage, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { NativeSettingsHeading } from './native-settings-heading';
import { StorageChats } from './native-storage-management';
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
  revision,
  onWorktrees,
}: {
  onWorktrees: () => void;
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  revision?: number;
}) {
  const copy = useTranslation('common');
  const [showChats, setShowChats] = useState(false);
  const [highlight, setHighlight] = useState<string>();
  const chatButton = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  useEffect(() => {
    if (!showChats && returning.current) {
      returning.current = false;
      chatButton.current?.focus({ preventScroll: true });
    }
  }, [showChats]);

  const [usage, setUsage] = useState<StorageUsage>();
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
      setUsage(result);
      setStatus('ready');
    } catch {
      if (id === current.current) setStatus('error');
    }
  }, [bridge, generation, storeId]);
  useEffect(() => {
    void refresh();
    return () => {
      current.current++;
    };
  }, [refresh]);
  const labels = {
    database: copy('storageDatabase'),
    blobs: copy('storageBlobs'),
    desktop: copy('storageDesktop'),
    other: copy('storageOther'),
  };
  const { size, share } = useStorageFormat();
  const total = usage ? storageGroups.reduce((sum, key) => sum + usage.sizes[key], 0) : 0;
  const volume = usage
    ? [
        { label: copy('storageUsed'), bytes: usage.capacity - usage.free },
        ...(usage.free > usage.available
          ? [{ label: copy('storageReserved'), bytes: usage.free - usage.available }]
          : []),
        { label: copy('storageAvailable'), bytes: usage.available },
      ]
    : [];
  if (showChats)
    return (
      <StorageChats
        bridge={bridge}
        generation={generation}
        storeId={storeId}
        revision={revision}
        onBack={() => {
          returning.current = true;
          setShowChats(false);
        }}
        onChange={refresh}
      />
    );
  const hover = (key: string) => ({
    'data-active': highlight === key || undefined,
    onMouseEnter: () => setHighlight(key),
    onMouseLeave: () => setHighlight(undefined),
  });
  return (
    <section className="settings-storage" aria-busy={status === 'loading'}>
      <NativeSettingsHeading title={copy('storage')} />
      <div className="storage-total">
        <h3>{copy('storageLocal')}</h3>
        <strong>{usage ? size(total) : '—'}</strong>
        <Button
          variant="ghost"
          size="sm"
          disabled={status === 'loading'}
          onClick={refresh}
          aria-label={copy('storageRefresh')}
          title={copy('storageRefresh')}
        >
          {status === 'loading' ? <ButtonSpinner active /> : <SettingsActionIcon name="refresh" />}
        </Button>
      </div>
      {status === 'error' && <p role="alert">{copy('storageFailed')}</p>}
      {!usage && status === 'loading' && <div className="storage-placeholder" aria-hidden="true" />}
      {usage && (
        <>
          <div className="storage-bar" data-empty={!total || undefined} aria-hidden="true">
            {storageGroups.map((key) => (
              <span
                key={key}
                {...hover(key)}
                style={{
                  flex: usage.sizes[key],
                  display: usage.sizes[key] ? 'block' : 'none',
                  color: `var(--storage-${key})`,
                }}
              />
            ))}
          </div>
          <dl className="storage-legend">
            {storageGroups.map((key) => (
              <div key={key} {...hover(key)}>
                <dt>
                  <i aria-hidden="true" style={{ backgroundColor: `var(--storage-${key})` }} />
                  {labels[key]}
                </dt>
                <dd>{size(usage.sizes[key])}</dd>
                <dd>{share(usage.sizes[key], total)}</dd>
              </div>
            ))}
          </dl>
          <details className="storage-volume">
            <summary>
              {copy('volumeCapacity')} · {size(usage.capacity)}
            </summary>
            <dl>
              {volume.map(({ label, bytes }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{size(bytes)}</dd>
                  <dd>{share(bytes, usage.capacity)}</dd>
                </div>
              ))}
            </dl>
          </details>
        </>
      )}
      {(['storageChats', 'storageTrees'] as const).map((kind) => (
        <div key={kind} className="storage-entry">
          {copy(kind)}
          <Button
            variant="secondary"
            size="sm"
            aria-label={`${copy('storageManage')} · ${copy(kind)}`}
            ref={kind === 'storageChats' ? chatButton : undefined}
            data-manage={kind}
            onClick={() => {
              if (kind === 'storageTrees') return onWorktrees();
              setHighlight(undefined);
              setShowChats(true);
            }}
          >
            {copy('storageManage')}
          </Button>
        </div>
      ))}
    </section>
  );
}
