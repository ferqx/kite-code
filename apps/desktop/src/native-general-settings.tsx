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

export function NativeGeneralSettings({
  bridge,
  generation,
  editor,
  retentionKey,
  onEditorChange,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  editor: DesktopEditor;
  retentionKey?: object;
  onEditorChange: (editor: DesktopEditor) => void;
}) {
  const fieldId = useId();
  const copy = useTranslation('common');
  return (
    <section className="general-settings" aria-label={copy('generalSettings')}>
      <NativeSettingsHeading title={copy('general')} />
      <div>
        <LanguageSetting />
        <NativeFileApplicationSettings
          key={generation}
          retentionKey={retentionKey}
          id={fieldId}
          bridge={bridge}
          generation={generation}
          editor={editor}
          onEditorChange={onEditorChange}
        />
      </div>
    </section>
  );
}

export function NativeEnvironmentSettings({
  bridge,
  generation,
  storeId,
  windowsShell,
  canConfigureWorktrees,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  windowsShell?: boolean;
  canConfigureWorktrees?: boolean;
}) {
  const copy = useTranslation('common');

  return (
    <section className="general-settings" aria-label={copy('executionEnvironment')}>
      <NativeSettingsHeading title={copy('executionEnvironment')} />
      <div>
        {!windowsShell && !(canConfigureWorktrees && storeId) && (
          <p>{copy('noEnvironmentSettings')}</p>
        )}
        {windowsShell && (
          <NativeShellSettings
            key={`shell:${generation}:${storeId}`}
            bridge={bridge}
            generation={generation}
            storeId={storeId}
          />
        )}
        {canConfigureWorktrees && storeId && (
          <NativeWorktreeSettings
            key={`worktree:${generation}:${storeId}`}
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
