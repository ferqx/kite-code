import { isSiteIconPixels } from '../visited-site-icons';
import { type BrowserTab, httpUrl } from './shared';
import { createTaskPreview } from './task-preview';

// Run in the guest, never in Root or Main. Chromium decodes the document's own
// icon under image/CORS restrictions. Only a fixed raster can cross the bridge.
const readTabIcon = `(async () => {
  if (location.protocol !== 'https:' && location.protocol !== 'http:') return;
  const links = document.querySelectorAll('link[rel~="icon" i]');
  for (let i = 0; i < Math.min(4, links.length || 1); i++) {
    try {
      const href = links[i]?.href || new URL('/favicon.ico', location.origin).href;
      if (href.length > 131072) continue;
      const url = new URL(href);
      if (url.username || url.password ||
          !((url.protocol === 'http:' && url.origin === location.origin) || url.protocol === 'https:' ||
            /^data:image\\/(png|gif|webp|x-icon|vnd.microsoft.icon|svg\\+xml)[;,]/i.test(href))) continue;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.referrerPolicy = 'no-referrer';
      img.fetchPriority = 'low';
      img.src = href;
      await img.decode();
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h || w > 1024 || h > 1024) continue;
      const ctx = new OffscreenCanvas(16, 16).getContext('2d');
      const scale = 16 / Math.max(w, h);
      ctx.drawImage(img, (16 - w * scale) / 2, (16 - h * scale) / 2, w * scale, h * scale);
      const pixels = ctx.getImageData(0, 0, 16, 16).data;
      if (pixels.some((v, i) => i % 4 === 3 && v > 24)) return btoa(String.fromCharCode(...pixels));
    } catch {}
  }
})()`;

/** Local display only. Never send these pixels to a model or the visited-source cache. */
export function createPageMedia(
  tab: BrowserTab,
  alive: () => boolean,
  publish: () => void,
  displayReady: () => boolean,
) {
  const contents = tab.view.webContents;
  let iconRevision = 0;
  let iconDocument: number | undefined;
  const readIcon = () => {
    if (!alive() || tab.state.error || !httpUrl(contents.getURL())) return;
    const revision = ++iconRevision;
    const document = tab.documentGeneration;
    iconDocument = document;
    const frame = contents.mainFrame;
    const generation = tab.generation;
    void contents.executeJavaScriptInIsolatedWorld(1004, [{ code: readTabIcon }]).then(
      (pixels) => {
        if (
          !alive() ||
          revision !== iconRevision ||
          document !== tab.documentGeneration ||
          generation !== tab.generation ||
          frame !== contents.mainFrame ||
          tab.state.error ||
          !isSiteIconPixels(pixels) ||
          tab.state.siteIconPixels === pixels
        )
          return;
        tab.state = { ...tab.state, siteIconPixels: pixels };
        publish();
      },
      () => {}, // A missing icon never changes the page's loading or error state.
    );
  };
  contents.on('page-favicon-updated', (_event, icons) => {
    if (!alive() || !icons) return;
    if (icons.length) return readIcon();
    iconRevision++;
    if (tab.state.siteIconPixels) {
      tab.state = { ...tab.state, siteIconPixels: undefined };
      publish();
    }
  });
  // A site with just /favicon.ico may never advertise a <link> to Electron.
  contents.on('did-finish-load', () => {
    if (iconDocument !== tab.documentGeneration) readIcon();
  });
  return createTaskPreview(tab, alive, displayReady);
}
