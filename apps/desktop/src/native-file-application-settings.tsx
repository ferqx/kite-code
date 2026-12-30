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

// The native overlay recreates its request bridge on each opening but retains the window port.
const catalogs = new WeakMap<object, { generation: number; catalog: DesktopFileApplications }>();

export function NativeFileApplicationSettings({
  id,
  bridge,
  retentionKey = bridge,
  generation,
  editor,
  onEditorChange,
}: {
  id: string;
  bridge: NativeSettingsRequestPort;
  retentionKey?: object;
  generation: number;
  editor: DesktopEditor;
  onEditorChange(editor: DesktopEditor): void;
}) {
  const settingsCopy = useTranslation('settings');

  const copy = useTranslation('common');

  const [catalog, setCatalog] = useState<DesktopFileApplications | undefined>(() => {
    const saved = catalogs.get(retentionKey);
    return saved?.generation === generation ? saved.catalog : undefined;
  });
  const [menuCatalog, setMenuCatalog] = useState<DesktopFileApplications>();
  const checking = !catalog;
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
        if (pending.current !== read) return;
        catalogs.set(retentionKey, { generation, catalog: result });
        setCatalog(result);
      })
      .catch(() => {
        if (pending.current === read)
          setCatalog((current) => ({ ...(current ?? fallback), incomplete: true }));
      })
      .finally(() => {
        if (pending.current !== read) return;
        pending.current = undefined;
      });
  }, [bridge, generation, retentionKey]);
  useEffect(() => {
    refresh();
    return () => {
      pending.current = undefined;
    };
  }, [refresh]);

  const visible = menuCatalog ?? catalog ?? fallback;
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
    const label = copy('missingApp');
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
        value={checking ? '' : value}
        options={checking ? [] : options}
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
