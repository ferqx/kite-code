import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type DesktopEditor,
  type DesktopFileApplication,
  type DesktopFileApplications,
  isDesktopEditor,
} from './file-changes-bridge';
import type { NativeSettingsRequestPort } from './native-bridge';
import { NativeSettingsSelect } from './native-settings-select';

const systemDefault: DesktopFileApplication = {
  id: 'system-default',
  get label() {
    return displayText('settings', 'systemDefault');
  },
};
const fallback: DesktopFileApplications = {
  kind: 'settings.general.fileApplications',
  preferred: 'system-default',
  applications: [systemDefault],
  incomplete: false,
};

export function NativeFileApplicationSettings({
  id,
  bridge,
  generation,
  editor,
  onEditorChange,
}: {
  id: string;
  bridge: NativeSettingsRequestPort;
  generation: number;
  editor: DesktopEditor;
  onEditorChange(editor: DesktopEditor): void;
}) {
  const settingsCopy = useTranslation('settings');

  const copy = useTranslation('common');

  const [catalog, setCatalog] = useState(fallback);
  const [menuCatalog, setMenuCatalog] = useState<DesktopFileApplications>();
  const [checking, setChecking] = useState(true);
  const pending = useRef<Promise<unknown> | undefined>(undefined);
  const refresh = useCallback(() => {
    if (pending.current) return;
    const read = bridge.request({ method: 'settings.general.fileApplications.read', generation });
    pending.current = read;
    void read
      .then((result) => {
        if (
          !result ||
          !('kind' in result) ||
          result.kind !== 'settings.general.fileApplications' ||
          !('applications' in result)
        )
          throw Error('file_applications_unavailable');
        if (pending.current === read) setCatalog(result);
      })
      .catch(() => {
        if (pending.current === read) setCatalog((current) => ({ ...current, incomplete: true }));
      })
      .finally(() => {
        if (pending.current !== read) return;
        pending.current = undefined;
        setChecking(false);
      });
  }, [bridge, generation]);
  useEffect(() => {
    refresh();
    return () => {
      pending.current = undefined;
    };
  }, [refresh]);

  const visible = menuCatalog ?? catalog;
  const value = editor === 'auto' ? visible.preferred : editor;
  const options = visible.applications.map(({ id, label: appLabel, icon }) => ({
    value: id,
    label: id === 'system-default' ? copy('appDefault') : appLabel,
    disabled: false,
    content: (
      <span className="settings-file-application">
        {icon ? (
          <img src={icon} alt="" width={18} height={18} />
        ) : (
          <span
            className={
              id === 'system-default'
                ? 'native-system-default-app-icon'
                : 'settings-file-application-icon'
            }
            aria-hidden="true"
          />
        )}
        <span>{id === 'system-default' ? copy('appDefault') : appLabel}</span>
      </span>
    ),
  }));
  if (!options.some((option) => option.value === value)) {
    const label = checking ? copy('chosenApp') : copy('missingApp');
    options.push({
      value,
      label,
      disabled: true,
      content: (
        <span className="settings-file-application">
          <span className="settings-file-application-icon" aria-hidden="true" />
          <span>{label}</span>
        </span>
      ),
    });
  }
  return (
    <label className="settings-row" htmlFor={id}>
      <span>
        <strong>{copy('openWith')}</strong>
        <small>{copy('openHint')}</small>
        {visible.incomplete && <small>{settingsCopy('someAppsCouldNotBeDetected')}</small>}
      </span>
      <NativeSettingsSelect
        id={id}
        aria-label={copy('openWith')}
        aria-busy={checking}
        disabled={checking}
        className="settings-file-application-trigger"
        contentClassName="settings-file-application-menu"
        value={value}
        options={options}
        onValueChange={(next) => {
          if (isDesktopEditor(next)) onEditorChange(next);
        }}
        onOpenChange={(open) => {
          setMenuCatalog(open ? catalog : undefined);
          if (open) refresh();
        }}
      />
    </label>
  );
}
