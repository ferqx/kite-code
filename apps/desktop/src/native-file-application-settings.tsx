import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type DesktopEditor,
  type DesktopFileApplication,
  type DesktopFileApplications,
  isDesktopEditor,
} from './file-changes-bridge';
import type { NativeSettingsRequestPort } from './native-bridge';
import { NativeSettingsSelect } from './native-settings-select';

const systemDefault: DesktopFileApplication = { id: 'system-default', label: '系统默认应用' };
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
  const options = visible.applications.map(({ id, label, icon }) => ({
    value: id,
    label,
    disabled: false,
    content: (
      <span className="settings-file-application">
        {icon ? (
          <img src={icon} alt="" width={18} height={18} />
        ) : (
          <span
            className={
              id === 'system-default'
                ? 'settings-file-application-icon settings-file-application-icon-system'
                : 'settings-file-application-icon'
            }
            aria-hidden="true"
          />
        )}
        <span>{label}</span>
      </span>
    ),
  }));
  if (!options.some((option) => option.value === value)) {
    const label = checking ? '已选应用' : '已选应用不可用';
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
        <strong>默认文件打开位置</strong>
        <small>选择打开项目文件的应用。本次运行期间生效。</small>
        {visible.incomplete && <small>部分应用暂时无法识别，重新打开菜单可重试。</small>}
      </span>
      <NativeSettingsSelect
        id={id}
        aria-label="默认文件打开位置"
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
