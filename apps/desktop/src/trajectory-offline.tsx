import { DesktopLabels, useTranslation } from '@kite-ai/ui/desktop/messages';

import { createRoot } from 'react-dom/client';
import { OfflineTrajectoryViewer } from './native-trajectory-offline';
import './native-tailwind.css';
import '@kite-ai/ui/desktop/style.css';

const root = document.getElementById('root');
if (!root) throw Error('trajectory_viewer_root_missing');
document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches
  ? 'dark'
  : 'light';
const files = window.kiteNative?.trajectoryFiles;
function OfflineWindow() {
  const contentText = useTranslation('content');
  return files ? (
    <OfflineTrajectoryViewer files={files} />
  ) : (
    <main className="kite-client trajectory-offline-window">
      <h1>{contentText('offlineExecutionTrace')}</h1>
      <p role="alert">{contentText('cannotReadLocalTraceCheckClientResources')}</p>
    </main>
  );
}
createRoot(root).render(
  <DesktopLabels>
    <OfflineWindow />
  </DesktopLabels>,
);
