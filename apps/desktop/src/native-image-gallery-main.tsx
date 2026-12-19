import { DesktopLabels } from '@kite-ai/ui/desktop/messages';
import { createRoot } from 'react-dom/client';
import { NativeImageGalleryViewer } from './native-image-gallery-viewer';
import { installNativeInputModality } from './native-input-modality';
import './native-tailwind.css';
import '@kite-ai/ui/desktop/style.css';
import './native-global-dialog.css';

if (/Macintosh|Mac OS X/i.test(navigator.userAgent))
  document.documentElement.dataset.platform = 'macos';
else if (/Windows/i.test(navigator.userAgent))
  document.documentElement.dataset.platform = 'windows';
installNativeInputModality(document);
createRoot(document.getElementById('root')!).render(
  <DesktopLabels>
    <NativeImageGalleryViewer bridge={window.kiteImageGalleryViewer} />
  </DesktopLabels>,
);
