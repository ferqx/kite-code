import { useId } from 'react';
import type { DesktopEditor } from './file-changes-bridge';
import type { NativeSettingsRequestPort } from './native-bridge';
import { NativeFileApplicationSettings } from './native-file-application-settings';
import { NativeSettingsHeading } from './native-settings-heading';
import { NativeShellSettings } from './native-shell-settings';
import { NativeWorktreeSettings } from './native-worktree-settings';

export function NativeGeneralSettings({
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
  const fieldId = useId();
  return (
    <section className="general-settings" aria-label="常规设置">
      <NativeSettingsHeading title="常规" />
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
