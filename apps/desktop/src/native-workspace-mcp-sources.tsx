import { Button } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useEffectEvent, useState } from 'react';
import type { NativeWorkspaceMcpDirectory } from './mcp-bridge';
import type { NativeSettingsRequestPort } from './native-bridge';
import type { PluginSession } from './native-plugin-mcp-settings';

export function NativeWorkspaceMcpSources({
  bridge,
  scope,
  query,
  onDirectory,
}: {
  bridge: NativeSettingsRequestPort;
  scope: PluginSession;
  query: string;
  onDirectory(hasRows: boolean): void;
}) {
  const copy = useTranslation('settings');
  const [directory, setDirectory] = useState<NativeWorkspaceMcpDirectory>();
  const [refresh, setRefresh] = useState(0);
  const [reading, setReading] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const clearDirectory = useEffectEvent(() => onDirectory(false));
  const read = useEffectEvent(() =>
    bridge.request({ method: 'settings.workspaceMcp.read', ...scope }),
  );
  useEffect(() => {
    return () => {
      clearDirectory();
    };
  }, []);
  useEffect(() => {
    let live = true;
    if (refresh > 0) setReading(true);
    void read()
      .then((result) => {
        if (
          live &&
          result &&
          'kind' in result &&
          result.kind === 'settings.workspaceMcp.directory' &&
          'sources' in result
        ) {
          setDirectory(result);
          setReadFailed(false);
        }
      })
      .catch(() => {
        if (live) setReadFailed(true);
      })
      .finally(() => {
        if (live) setReading(false);
      });
    return () => {
      live = false;
    };
  }, [refresh]);
  const matched = (directory?.sources ?? []).filter(({ name }) =>
    name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const visible = !!(matched.length || readFailed);
  useEffect(() => onDirectory(visible), [onDirectory, visible]);
  if (!visible) return null;
  return (
    <section className="plugin-settings-mcp" aria-label={copy('workspaceMcpSources')}>
      <h3>{copy('workspaceMcpSources')}</h3>
      {matched.map(({ name }) => (
        <div key={name}>{name}</div>
      ))}
      {readFailed && (
        <>
          <p role="alert">{copy('settingsUnreadableRefreshList')}</p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={reading}
            onClick={() => setRefresh((n) => n + 1)}
          >
            {copy('retryLoadingMCP')}
          </Button>
        </>
      )}
    </section>
  );
}
