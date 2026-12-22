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
  const [rows, setRows] = useState<NativeWorkspaceMcpDirectory['sources']>([]);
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
    let live = true;
    void read()
      .then((result) => {
        if (
          live &&
          result &&
          'kind' in result &&
          result.kind === 'settings.workspaceMcp.directory' &&
          'sources' in result
        )
          setRows(result.sources);
      })
      .catch(() => {});
    return () => {
      live = false;
      active.current = false;
      clearDirectory();
    };
  }, []);
  const matched = rows.filter(
    ({ name, reviewId }) => reviewId && name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  useEffect(() => onDirectory(matched.length > 0), [onDirectory, matched.length]);
  if (!matched.length) return null;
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
            disabled={submitting}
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
      {failed && <p role="alert">{copy('workspaceMcpReviewRequestFailed', { 0: failed })}</p>}
    </section>
  );
}
