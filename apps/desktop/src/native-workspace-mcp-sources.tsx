import { Button } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { NativeWorkspaceMcpDirectory } from './mcp-bridge';
import type { NativeSettingsRequestPort } from './native-bridge';
import type { PluginSession } from './native-plugin-mcp-settings';

export function NativeWorkspaceMcpSources({
  bridge,
  scope,
  query,
  onReturnToSession,
  onDirectory,
}: {
  bridge: NativeSettingsRequestPort;
  scope: PluginSession;
  query: string;
  onReturnToSession(): void;
  onDirectory(hasRows: boolean): void;
}) {
  const copy = useTranslation('settings');
  const [directory, setDirectory] = useState<NativeWorkspaceMcpDirectory>();
  const [refresh, setRefresh] = useState(0);
  const [reading, setReading] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState<string>();
  const active = useRef(false);
  const flight = useRef(false);
  const clearDirectory = useEffectEvent(() => onDirectory(false));
  const read = useEffectEvent(() =>
    bridge.request({ method: 'settings.workspaceMcp.read', ...scope }),
  );
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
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
          setFailed(undefined);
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
  const status = directory?.reviewStatus;
  const matched = (directory?.sources ?? []).filter(
    ({ name, reviewId }) => reviewId && name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const visible = !!(matched.length || status || failed || readFailed);
  useEffect(() => onDirectory(visible), [onDirectory, visible]);
  if (!visible) return null;
  return (
    <section className="plugin-settings-mcp" aria-label={copy('workspaceMcpSources')}>
      <h3>{copy('workspaceMcpSources')}</h3>
      {matched.map(({ name, reviewId }) => (
        <div key={name}>
          <span>{name}</span>{' '}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-label={copy('workspaceMcpReviewSourceNamed', { 0: name })}
            disabled={submitting || reading || !!failed || readFailed}
            onClick={async () => {
              if (!reviewId || flight.current) return;
              flight.current = true;
              setSubmitting(true);
              setFailed(undefined);
              try {
                const result = await bridge.request({
                  method: 'settings.workspaceMcp.review',
                  ...scope,
                  reviewId,
                });
                if (
                  !result ||
                  !('kind' in result) ||
                  result.kind !== 'settings.workspaceMcp.reviewRequested'
                )
                  throw Error();
                if (active.current) onReturnToSession();
              } catch {
                if (active.current) setFailed(name);
              } finally {
                flight.current = false;
                if (active.current) setSubmitting(false);
              }
            }}
          >
            {copy('workspaceMcpReviewSource')}
          </Button>
        </div>
      ))}
      {readFailed && <p role="alert">{copy('settingsUnreadableRefreshList')}</p>}
      {status === 'other_session' && <p>{copy('workspaceMcpReviewInOtherChat')}</p>}
      {failed && !readFailed && (
        <p role="alert">{copy('workspaceMcpReviewRequestFailed', { 0: failed })}</p>
      )}
      {status === 'pending' && (
        <Button type="button" size="sm" variant="secondary" onClick={onReturnToSession}>
          {copy('returnToChat')}
        </Button>
      )}
      {status === 'unknown' && <p role="alert">{copy('resultPendingConfirmation')}</p>}
      {(status || failed || readFailed) && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={reading}
          onClick={() => setRefresh((n) => n + 1)}
        >
          {copy('retryLoadingMCP')}
        </Button>
      )}
    </section>
  );
}
