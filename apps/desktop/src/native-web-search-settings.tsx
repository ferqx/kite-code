import { NativeSettingsHeading } from './native-settings-heading';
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

function selectionHint(facts: SearchView, value: string) {
  if (value === 'disabled') return displayText('settings', 'webSearchDisabled');
  if (!facts.bindingChoices) return displayText('settings', 'searchSettingsAreReadonlyOnThis');
  if (value === 'unavailable')
    return displayText('settings', 'bindingUnavailableSelectAutomaticOrLink');
  if (value !== 'auto') return displayText('settings', 'newTasksInAllChatsUse');
  return facts.bindingChoices.length
    ? displayText('settings', 'chooseByChatModelOrLink')
    : displayText('settings', 'noProvidersAvailableConfigureAWeb');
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
  const editable =
    facts?.canWrite &&
    facts.bindingChoices !== undefined &&
    (options.length > 1 || current !== 'auto');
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
        [],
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
  const placeholder =
    value === 'disabled'
      ? settingsCopy('off')
      : value === 'unavailable'
        ? settingsCopy('bindingUnavailable')
        : '';
  return (
    <section
      className="general-settings web-search-preferences"
      aria-label={settingsCopy('webSearchSettings')}
      aria-busy={busy}
    >
      <NativeSettingsHeading title={displayText('common', 'searchWeb')} />
      <div className="settings-row">
        <span>
          <label htmlFor={field}>
            <strong>{settingsCopy('searchProvider')}</strong>
          </label>
          <small id={`${field}-hint`} role={error ? 'alert' : undefined}>
            {error || (facts ? selectionHint(facts, value) : null)}
          </small>
        </span>
        {!facts && error ? (
          <Button
            type="button"
            variant="outline"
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
            aria-describedby={`${field}-hint`}
            className="search-provider-trigger"
            contentClassName="search-provider-menu"
            disabled={busy || !editable}
            value={options.some((option) => option.value === value) ? value : ''}
            placeholder={placeholder}
            options={options}
            onValueChange={(next) => void save(next)}
          />
        )}
      </div>
    </section>
  );
}
