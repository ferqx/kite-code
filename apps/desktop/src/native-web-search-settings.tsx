import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';

import './native-web-search-settings.css';
import { Button } from '@kite-ai/ui/desktop';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { NativeSettingsSelect } from './native-settings-select';
import { nativeSearchSettingsPort } from './native-web-search-bridge';
import type { SearchView, WebSearchSettingsPort } from './web-search-settings-model';

type SettingsPort = Pick<WebSearchSettingsPort, 'read' | 'save'>;
export function NativeBoundWebSearchSettings({
  bridge,
  generation,
  storeId,
  sessionId,
  onWritingChange,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId: string;
  sessionId?: string;
  onWritingChange: (pending: boolean) => void;
}) {
  const port = useMemo(
    () => nativeSearchSettingsPort(bridge, { generation, expectedStoreId: storeId }, sessionId),
    [bridge, generation, storeId, sessionId],
  );
  return (
    <NativeWebSearchSettings
      key={JSON.stringify([generation, storeId, sessionId])}
      port={port}
      onWritingChange={onWritingChange}
    />
  );
}

const automatic = {
  value: 'auto',
  get label() {
    return displayText('settings', 'automatic');
  },
};
function selection(facts: SearchView) {
  const { draft, bindingChoices } = facts;
  if (draft.mode === 'disabled') return 'disabled';
  if (draft.mode === 'auto') return 'auto';
  return bindingChoices?.some((choice) => choice.id === draft.providerId)
    ? draft.providerId!
    : 'unavailable';
}

export function NativeWebSearchSettings({
  port,
  onWritingChange,
}: {
  port: SettingsPort;
  onWritingChange?: (pending: boolean) => void;
}) {
  const settingsCopy = useTranslation('settings');

  const field = useId();
  const [facts, setFacts] = useState<SearchView>();
  const [saving, setSaving] = useState<string>();
  const [error, setError] = useState('');
  const epoch = useRef(0);
  const pending = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const read = useCallback(async () => {
    if (pending.current) return;
    const token = ++epoch.current;
    pending.current = true;
    setError('');
    try {
      const view = await port.read();
      if (token === epoch.current) setFacts(view);
    } catch {
      if (token === epoch.current) setError(displayText('settings', 'searchProvidersUnavailable'));
    } finally {
      if (token === epoch.current) pending.current = false;
    }
  }, [port]);
  useEffect(() => {
    void read();
    return () => {
      epoch.current++;
      pending.current = false;
    };
  }, [read]);

  const current = facts && selection(facts);
  const value = saving ?? current ?? 'loading';
  const options = [
    automatic,
    ...(facts?.bindingChoices ?? []).map(({ id, name }) => ({ value: id, label: name })),
  ];
  const editable = facts?.canWrite && facts.bindingChoices !== undefined;
  useLayoutEffect(() => {
    if (saving || !facts || !restoreFocus.current) return;
    restoreFocus.current = false;
    const node = trigger.current;
    if (
      node &&
      (document.activeElement === document.body ||
        document.activeElement === node.closest('[role="dialog"]'))
    )
      node.focus({ preventScroll: true });
  }, [saving, facts]);
  useLayoutEffect(() => {
    if (!saving) return;
    onWritingChange?.(true);
    return () => onWritingChange?.(false);
  }, [saving, onWritingChange]);
  async function save(next: string) {
    if (
      !facts ||
      !editable ||
      pending.current ||
      next === current ||
      !options.some((option) => option.value === next)
    )
      return;
    const token = ++epoch.current;
    pending.current = true;
    restoreFocus.current = true;
    setSaving(next);
    setError('');
    try {
      const updated = await port.save(
        facts.revision,
        next === 'auto'
          ? { mode: 'auto', providers: [] }
          : { mode: 'provider', providerId: next, providers: [] },
      );
      if (token !== epoch.current) return;
      setFacts(updated);
      if (selection(updated) !== next) setError(settingsCopy('settingsChangedCheckSelection'));
    } catch {
      if (token !== epoch.current) return;
      // Reconcile a lost acknowledgement or stale read set without repeating the write.
      const latest = await port.read().catch(() => undefined);
      if (token !== epoch.current) return;
      setFacts(latest);
      if (!latest) setError(settingsCopy('saveUnconfirmedReload'));
      else if (selection(latest) !== next)
        setError(settingsCopy('couldNotSaveSearchProviderSelect'));
    } finally {
      if (token === epoch.current) {
        pending.current = false;
        setSaving(undefined);
      }
    }
  }
  const busy = !!saving || (!facts && !error);
  const notice =
    error ||
    (facts && !facts.bindingChoices
      ? settingsCopy('searchSettingsAreReadonlyOnThis')
      : value === 'unavailable'
        ? settingsCopy('bindingUnavailableSelectAutomaticOrLink')
        : undefined);
  const placeholder =
    value === 'disabled'
      ? settingsCopy('off')
      : value === 'unavailable'
        ? settingsCopy('bindingUnavailable')
        : '';
  return (
    <section
      className="web-search-preferences settings-row"
      aria-label={settingsCopy('webSearchSettings')}
      aria-busy={busy}
    >
      <span>
        <label htmlFor={field}>
          <strong>{displayText('common', 'searchWeb')}</strong>
        </label>
        <span>
          <small id={`${field}-hint`}>{settingsCopy('chooseByChatModelOrLink')}</small>{' '}
          {notice && (
            <small id={`${field}-notice`} role={error ? 'alert' : undefined}>
              {notice}
            </small>
          )}
        </span>
      </span>
      {!facts && error ? (
        <Button
          type="button"
          variant="outline"
          aria-describedby={`${field}-notice`}
          onClick={() => {
            restoreFocus.current = true;
            void read();
          }}
        >
          {settingsCopy('webSearchSettingsReload')}
        </Button>
      ) : (
        <NativeSettingsSelect
          ref={trigger}
          id={field}
          aria-label={settingsCopy('searchProvider')}
          aria-describedby={notice ? `${field}-hint ${field}-notice` : `${field}-hint`}
          className="search-provider-trigger"
          contentClassName="search-provider-menu"
          disabled={busy || !editable}
          value={options.some((option) => option.value === value) ? value : ''}
          placeholder={placeholder}
          options={options}
          onValueChange={(next) => void save(next)}
        />
      )}
    </section>
  );
}
