import { useLanguagePicker } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useId } from 'react';
import type { DesktopEditor } from './file-changes-bridge';
import type { NativeSettingsRequestPort } from './native-bridge';
import { NativeFileApplicationSettings } from './native-file-application-settings';
import { NativeSettingsHeading } from './native-settings-heading';
import { NativeSettingsSelect } from './native-settings-select';
import { NativeShellSettings } from './native-shell-settings';
import { NativeWorktreeSettings } from './native-worktree-settings';

export function NativeGeneralSettings() {
  const copy = useTranslation('common');
  return (
    <section className="general-settings" aria-label={copy('generalSettings')}>
      <NativeSettingsHeading title={copy('general')} />
      <div>
        <LanguageSetting />
      </div>
    </section>
  );
}

export function NativeEnvironmentSettings({
  bridge,
  generation,
  storeId,
  editor,
  onEditorChange,
  windowsShell,
  canConfigureWorktrees,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  editor: DesktopEditor;
  onEditorChange: (editor: DesktopEditor) => void;
  windowsShell?: boolean;
  canConfigureWorktrees?: boolean;
}) {
  const copy = useTranslation('common');

  const fieldId = useId();
  return (
    <section className="general-settings" aria-label={copy('executionEnvironment')}>
      <NativeSettingsHeading title={copy('executionEnvironment')} />
      <div>
        <NativeFileApplicationSettings
          key={generation}
          id={`${fieldId}-field-1`}
          bridge={bridge}
          generation={generation}
          editor={editor}
          onEditorChange={onEditorChange}
        />
        {windowsShell && (
          <NativeShellSettings
            key={`${generation}:${storeId}`}
            bridge={bridge}
            generation={generation}
            storeId={storeId}
          />
        )}
        {canConfigureWorktrees && storeId && (
          <NativeWorktreeSettings
            key={`${generation}:${storeId}`}
            bridge={bridge}
            generation={generation}
            storeId={storeId}
          />
        )}
      </div>
    </section>
  );
}

function LanguageSetting() {
  const id = useId();
  const { label, error, pending, ...picker } = useLanguagePicker();
  return (
    <label className="settings-row kite-language-picker" htmlFor={id}>
      <span>
        <strong>{label}</strong>
        {error && (
          <small role="alert" id={id + '-error'}>
            {error}
          </small>
        )}
      </span>
      <NativeSettingsSelect
        {...picker}
        id={id}
        aria-label={label}
        disabled={pending}
        aria-busy={pending}
        aria-describedby={error ? id + '-error' : undefined}
      />
    </label>
  );
}
