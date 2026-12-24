import { Button as DesktopButton, useErrorFeedback } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  NativeSettingsRequestPort,
  NativeShellPreference,
  NativeShellSettingsFacts,
} from './native-bridge';
import { NativeSettingsSelect } from './native-settings-select';

const names = {
  'git-bash': 'Git Shell',
  powershell: 'PowerShell',
};

export function NativeShellSettings({
  bridge,
  generation,
  storeId,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
}) {
  const settingsCopy = useTranslation('settings');

  const copy = useTranslation('common');

  const id = useId();
  const observation = useRef<AbortController | null>(null);
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const [facts, setFacts] = useState<NativeShellSettingsFacts>();
  const [needsRead, setNeedsRead] = useState(false);
  const reportError = useErrorFeedback();
  const [enabled, setEnabled] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [failed, setFailed] = useState(false);
  async function enableGuard() {
    setInstalling(true);
    setFailed(false);
    try {
      const result = await bridge.request({
        method: 'settings.general.sandbox.enable',
        generation,
      });
      if (!result || !('kind' in result) || result.kind !== 'settings.general.sandbox')
        setFailed(true);
      else setEnabled(result.status === 'ready');
    } catch {
      setFailed(true);
    } finally {
      setInstalling(false);
    }
  }
  const read = useCallback(
    async (preference?: NativeShellPreference) => {
      const result = await bridge.request(
        preference === undefined
          ? { method: 'settings.general.shell.read', generation }
          : { method: 'settings.general.shell.save', generation, preference },
      );
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.general.shell' ||
        !('preference' in result) ||
        result.storeId !== storeId
      )
        throw Error('desktop_shell_settings_unavailable');
      return result;
    },
    [bridge, generation, storeId],
  );

  const refresh = useCallback(() => {
    if (!storeId) return;
    observation.current?.abort();
    const current = new AbortController();
    observation.current = current;
    setNeedsRead(false);
    void read()
      .then((value) => {
        if (!current.signal.aborted) setFacts(value);
      })
      .catch(() => {
        if (current.signal.aborted) return;
        setNeedsRead(true);
      });
  }, [read, storeId]);

  useEffect(() => {
    refresh();
    return () => observation.current?.abort();
  }, [refresh]);

  const choices = ['git-bash', 'powershell'] as const;
  const options =
    facts &&
    choices.map((value) => {
      const disabled =
        (value === 'git-bash' && !facts.gitBashAvailable) ||
        (value === 'powershell' && !facts.powerShellAvailable);
      const name =
        value === 'powershell' && facts.powerShellVersion
          ? `PowerShell ${facts.powerShellVersion}`
          : names[value];
      return {
        value,
        label: disabled ? settingsCopy('shellSettings0Unavailable', { 0: String(name) }) : name,
        disabled,
      };
    });
  async function save(preference: string) {
    const choice = options?.find((option) => option.value === preference && !option.disabled);
    const current = observation.current;
    if (
      !choice ||
      !current ||
      current.signal.aborted ||
      choice.value === facts?.preference ||
      saving.current
    )
      return;
    saving.current = true;
    setPending(true);
    try {
      const value = await read(choice.value);
      if (!current.signal.aborted) setFacts(value);
    } catch {
      // A lost response does not authorize sending a second save.
      if (current.signal.aborted) return;
      const value = await read().catch(() => undefined);
      if (current.signal.aborted) return;
      setFacts(value);
      if (value?.preference !== choice.value) {
        setNeedsRead(!value);
        reportError?.(
          value ? settingsCopy('selectionUnconfirmedRetry') : settingsCopy('saveUnconfirmedReload'),
        );
      }
    } finally {
      saving.current = false;
      if (!current.signal.aborted) setPending(false);
    }
  }
  const selectedUnavailable = options?.find(({ value }) => value === facts?.preference)?.disabled;
  return (
    <>
      <div className="settings-row" aria-busy={pending || (!facts && !needsRead) || undefined}>
        <span>
          <label htmlFor={id}>
            <strong>{copy('shell')}</strong>
          </label>
          <small id={`${id}-hint`}>
            {copy('shellHint')}
            {selectedUnavailable && settingsCopy('selectedShellUnavailableChooseAnother')}
          </small>
          {!facts && needsRead && (
            <small role="alert">{settingsCopy('cannotLoadTerminalSettingsReload')}</small>
          )}
        </span>
        {!facts && needsRead ? (
          <DesktopButton type="button" variant="outline" onClick={refresh}>
            {copy('reload')}
          </DesktopButton>
        ) : (
          <NativeSettingsSelect
            id={id}
            aria-label={copy('shell')}
            aria-describedby={`${id}-hint`}
            disabled={!facts}
            value={facts?.preference ?? 'loading'}
            options={options ?? [{ value: 'loading', label: copy('loading') }]}
            onValueChange={(value) => void save(value)}
          />
        )}
      </div>
      <div className="settings-row">
        <span>
          <strong>{settingsCopy('sandboxGuard')}</strong>
          {failed && <small role="alert">{settingsCopy('sandboxGuardFailed')}</small>}
        </span>
        <DesktopButton
          type="button"
          variant="outline"
          disabled={installing}
          onClick={() => void enableGuard()}
        >
          {settingsCopy(enabled ? 'sandboxGuardEnabled' : 'sandboxGuardEnable')}
        </DesktopButton>
      </div>
    </>
  );
}
