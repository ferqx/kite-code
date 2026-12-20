import { Switch } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useId, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { NativeSettingsHeading } from './native-settings-heading';

export function NativeNetworkSettings({
  bridge,
  generation,
  storeId,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
}) {
  const copy = useTranslation('common');
  return (
    <section className="general-settings" aria-label={copy('network')}>
      <NativeSettingsHeading title={copy('network')} />
      <div>
        {storeId && (
          <McpTlsSetting
            key={`tls-${generation}-${storeId}`}
            bridge={bridge}
            generation={generation}
            storeId={storeId}
          />
        )}
      </div>
    </section>
  );
}
function McpTlsSetting({
  bridge,
  generation,
  storeId,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId: string;
}) {
  const t = useTranslation('settings');
  const id = useId();
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    void bridge
      .request({ method: 'settings.general.mcpTls.read', generation, expectedStoreId: storeId })
      .then((value) => {
        if (!live) return;
        if (
          value &&
          'kind' in value &&
          value.kind === 'settings.general.mcpTls' &&
          'enabled' in value &&
          value.storeId === storeId
        )
          setEnabled(value.enabled);
        else if (value) setError(true);
      })
      .catch(() => {
        if (live) setError(true);
      });
    return () => {
      live = false;
    };
  }, [bridge, generation, storeId]);
  async function save(next: boolean) {
    setBusy(true);
    try {
      const value = await bridge.request({
        method: 'settings.general.mcpTls.save',
        generation,
        expectedStoreId: storeId,
        enabled: next,
      });
      if (
        !value ||
        !('kind' in value) ||
        value.kind !== 'settings.general.mcpTls' ||
        !('enabled' in value) ||
        value.storeId !== storeId ||
        value.enabled !== next
      )
        throw Error();
      setEnabled(next);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="settings-row">
      <span>
        <strong>{t('skipMcpTls')}</strong>
        <small id={id}>{t('skipMcpTlsHelp')}</small>
        {error && <small role="alert">{t('skipMcpTlsError')}</small>}
      </span>
      <Switch
        aria-label={t('skipMcpTls')}
        aria-describedby={id}
        checked={enabled ?? false}
        disabled={enabled === undefined || busy}
        onCheckedChange={(value) => void save(value)}
      />
    </div>
  );
}
