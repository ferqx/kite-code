import { existsSync, readFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { release } from 'node:os';
import { join, resolve, sep } from 'node:path';
import {
  app,
  ipcMain,
  nativeTheme,
  shell,
  type WebContents,
  type WebContentsView,
  type WebFrameMain,
} from 'electron';
import { nativeBrowserHistory } from '../electron/browser-history';
import { desktopContentSecurityPolicy } from '../electron/development';
import { registerNativeExternalLinks } from '../electron/external-links';
import { macosAddressPopup } from '../electron/macos-address-popup';
import { registerNativeBrowserIpc } from '../electron/native-browser';
import type { NativeFrameObservation } from '../electron/native-frame-readiness';
import {
  createNativeRootWindow,
  getNativeRootView,
  type NativeRootWindow,
} from '../electron/native-root-window';
import { loadWindowsAccess } from '../electron/windows-access';

declare const __KITE_TEST_ADDRESS_ASSET__: { relativePath: string; sha256: string } | null;
const directory = resolve(process.argv.at(-1)!);
// Match Native renderer/Main's platform and material CSS branches.
const platform =
  process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : undefined;
const material =
  process.platform === 'win32' && Number(release().split('.')[2]) >= 22621
    ? 'mica'
    : process.platform === 'darwin'
      ? 'vibrancy'
      : 'none';
app.setPath('userData', join(directory, 'profile'));
type FrameSample = { callbacks: number; recent: NativeFrameObservation[] };
declare global {
  var browserTabsHostFixture: {
    window: NativeRootWindow;
    rootView: WebContentsView;
    origin: string;
    hits: Record<string, number>;
    frameSamples: Map<number, FrameSample>;
    externalUrls: string[];
    suggestions: { count: number; active: number };
    forwardExternal: boolean;
    recoverEnginePage: boolean;
    releaseSlowDocuments(): void;
    retained?: { contents: WebContents; view: WebContentsView; frame: WebFrameMain };
  };
}
void app.whenReady().then(async () => {
  const hits: Record<string, number> = {};
  const slowScripts = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    hits[url.pathname] = (hits[url.pathname] ?? 0) + 1;
    if (url.pathname === '/') {
      response.setHeader('content-security-policy', desktopContentSecurityPolicy(null));
      response.setHeader('content-type', 'text/html');
      response.end(
        `<!doctype html><html data-theme="dark" data-native-window="true"${platform ? ` data-platform="${platform}"` : ''} data-window-material="${material}"><head><link rel="stylesheet" href="/browser-ui.css"></head><body><div id="root"></div><script type="module" src="/browser-ui.js"></script></body></html>`,
      );
    } else if (url.pathname === '/slow-document') {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end(
        '<!doctype html><title>Slow document</title><h1>Slow document</h1><script src="/pending-script"></script>',
      );
    } else if (url.pathname === '/slow-response' || url.pathname === '/slow-message-link') {
      slowScripts.add(response);
      response.on('close', () => slowScripts.delete(response));
    } else if (url.pathname === '/pending-script') {
      response.setHeader('content-type', 'text/javascript');
      slowScripts.add(response);
      response.on('close', () => slowScripts.delete(response));
    } else if (/^\/tab-\d+$/.test(url.pathname)) {
      const title = `Fixture Tab ${url.pathname.slice(5)}`;
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end(`<!doctype html><title>${title}</title><h1>${title}</h1><input id="retained">`);
    } else if (url.pathname === '/favicon.ico' || url.pathname === '/two.svg') {
      const fill = url.pathname === '/favicon.ico' ? '#226644' : '#cc7733';
      response.setHeader('content-type', 'image/svg+xml');
      response.end(
        `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="${fill}"/></svg>`,
      );
    } else if (['/one', '/two', '/message-one', '/message-two'].includes(url.pathname)) {
      const title = url.pathname.endsWith('one') ? 'Page One' : 'Page Two';
      const icon = url.pathname === '/two' ? '<link rel="icon" href="/two.svg">' : '';
      response.setHeader('content-type', 'text/html');
      response.end(
        `<html><head><title>${title}</title>${icon}</head><body><h1>${title}</h1><input id="retained" aria-label="Retained form"><a id="next" href="/two">Next</a><a id="file" href="file:///C:/private.txt">File</a><a id="popup" href="/two" target="_blank">Popup</a><a id="download" href="/download">Download</a><div style="height:1000px">Reading content</div><h2 id="reading">Retained reading position</h2><div style="height:1000px">More content</div></body></html>`,
      );
    } else if (
      url.pathname === '/engine-failure' &&
      !globalThis.browserTabsHostFixture.recoverEnginePage
    ) {
      request.socket.destroy();
    } else if (url.pathname === '/engine-failure' || url.pathname === '/site-404') {
      const title = url.pathname === '/site-404' ? 'Site supplied 404' : 'Recovered engine page';
      response.writeHead(url.pathname === '/site-404' ? 404 : 200, {
        'content-type': 'text/html; charset=utf-8',
      });
      response.end(`<!doctype html><title>${title}</title><h1>${title}</h1>`);
    } else if (url.pathname === '/download') {
      response.setHeader('content-disposition', 'attachment; filename="example.txt"');
      response.end('example');
    } else if (url.pathname === '/foreign') {
      response.setHeader('content-type', 'text/html');
      response.end('<html><body>Foreign window</body></html>');
    } else {
      const file = resolve(directory, `.${url.pathname}`);
      if (
        !file.startsWith(directory + sep) ||
        !existsSync(file) ||
        !/\.(?:js|css|woff2)$/.test(file)
      ) {
        response.statusCode = 404;
        response.end();
        return;
      }
      response.setHeader(
        'content-type',
        file.endsWith('.js')
          ? 'text/javascript'
          : file.endsWith('.css')
            ? 'text/css'
            : 'font/woff2',
      );
      response.end(readFileSync(file));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('fixture_server_missing');
  const origin = `http://127.0.0.1:${address.port}`;
  const window = createNativeRootWindow({
    width: 1280,
    height: 800,
    show: false,
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : {}),
    // Exercise the same Windows titlebar, transparent Root and material as the
    // ordinary client. A framed, opaque fixture has a different paint path.
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: {
            color: '#00000000',
            symbolColor: nativeTheme.shouldUseDarkColors ? '#eeeeee' : '#222222',
            height: 32,
          },
          ...(material === 'mica' ? { backgroundMaterial: 'mica' as const } : {}),
          backgroundColor:
            material === 'mica'
              ? '#00000000'
              : nativeTheme.shouldUseDarkColors
                ? '#191919'
                : '#fafafa',
        }
      : {}),
    webPreferences: {
      preload: join(directory, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      ...(process.platform !== 'win32' ? { backgroundThrottling: false } : {}),
    },
  });
  // The renderer supplies explicit Root-local draft owners. No Core selection
  // or Agent page/control authority is fabricated for this manual fixture.
  const frameSamples = new Map<number, FrameSample>();
  const suggestions = { count: 0, active: -1 };
  const popup =
    process.platform === 'win32' && __KITE_TEST_ADDRESS_ASSET__
      ? loadWindowsAccess({
          path: join(directory, __KITE_TEST_ADDRESS_ASSET__.relativePath),
          sha256: __KITE_TEST_ADDRESS_ASSET__.sha256,
        }).addressSuggestions
      : macosAddressPopup(directory, __KITE_TEST_ADDRESS_ASSET__);
  registerNativeBrowserIpc({
    ipcMain,
    window,
    rendererUrl: `${origin}/`,
    observeFrame(id, event) {
      let sample = frameSamples.get(id);
      if (!sample) {
        sample = { callbacks: 0, recent: [] };
        frameSamples.set(id, sample);
      }
      if (event.stage === 'frame') sample.callbacks++;
      if (sample.recent.length === 8) sample.recent.shift();
      sample.recent.push(event);
    },
    addressHistory: nativeBrowserHistory(join(app.getPath('userData'), 'browser-history')),
    addressSuggestions: popup
      ? (handle, ...args) => {
          const visible = popup(handle, ...args);
          suggestions.count = visible && args[0] ? args[0].entries.length : 0;
          suggestions.active = visible && args[0] ? args[0].active : -1;
          return visible;
        }
      : undefined,
  });
  const externalUrls: string[] = [];
  registerNativeExternalLinks(window, `${origin}/`, async (url) => {
    externalUrls.push(url);
    if (globalThis.browserTabsHostFixture.forwardExternal) await shell.openExternal(url);
  });
  const rootView = getNativeRootView(window);
  if (!rootView || rootView.webContents !== window.webContents)
    throw Error('fixture_exact_root_view_missing');
  globalThis.browserTabsHostFixture = {
    rootView,
    window,
    origin,
    hits,
    externalUrls,
    frameSamples,
    suggestions,
    forwardExternal: false,
    recoverEnginePage: false,
    releaseSlowDocuments() {
      for (const response of slowScripts) response.end('');
      slowScripts.clear();
    },
  };
  await window.loadURL(`${origin}/`);
  app.once('will-quit', () => {
    server.closeAllConnections();
    server.close();
  });
});
