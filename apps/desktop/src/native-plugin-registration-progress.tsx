import { currentLanguage, displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import type { PluginProgress } from './plugin-bridge';

import '../../../packages/plugins/assets/styles/native-plugin-registration-progress.css';

const phaseLabels = {
  get fetch() {
    return displayText('settings', 'fetchingPluginFiles');
  },
  get verify() {
    return displayText('settings', 'checkingManifest');
  },
  get register() {
    return displayText('settings', 'registeringPlugin');
  },
  get confirm() {
    return displayText('settings', 'checkingRegistration');
  },
} satisfies Record<PluginProgress['phase'], string>;

export function NativePluginRegistrationProgress({ progress }: { progress: PluginProgress }) {
  const settingsCopy = useTranslation('settings');

  const label = phaseLabels[progress.phase];
  const { completed, total } = progress.phase === 'register' ? progress : {};
  const count =
    completed !== undefined && total !== undefined && total > 0
      ? settingsCopy('item01Files', {
          0: String(completed.toLocaleString(currentLanguage())),
          1: String(total.toLocaleString(currentLanguage())),
        })
      : undefined;

  return (
    <div className="plugin-registration-progress">
      <div className="plugin-registration-labels">
        <span role="status">{label}</span>
        {count && <span className="plugin-registration-count">{count}</span>}
      </div>
      <progress
        aria-label={label}
        aria-valuetext={count}
        max={count ? total : undefined}
        value={count ? completed : undefined}
      />
    </div>
  );
}

export function PluginRegistrationFeedback({
  error,
  notice,
  progress,
}: {
  error: string;
  notice?: string;
  progress?: PluginProgress;
}) {
  if (!error && !notice && !progress) return null;
  return (
    <div className="plugin-settings-operation-feedback">
      {error && (
        <p className="provider-notice provider-notice-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="plugin-settings-detail-note" role="status">
          {notice}
        </p>
      )}
      {progress && <NativePluginRegistrationProgress progress={progress} />}
    </div>
  );
}
