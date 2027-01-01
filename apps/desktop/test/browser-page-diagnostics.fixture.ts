import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';

// Explicit test entry only. Each runner owns a separate disposable browser,
// validates the complete batch before launch and cannot attach to Kite.
export {
  type BrowserDiagnosticsRequest,
  runBrowserDiagnostics,
} from './browser-diagnostics-operations.fixture';
export {
  type ReactDiagnosticsRequest,
  runReactDiagnostics,
} from './browser-diagnostics-react.fixture';
export {
  runWebMcpDiagnostics,
  type WebMcpDiagnosticsRequest,
} from './browser-diagnostics-webmcp.fixture';

// Closed synthetic targets. Callers cannot supply URLs, profiles, JS or capture paths.
const origin = 'https://diagnostics.invalid';
const style = 'https://diagnostics.invalid/style.css';
const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,"><link rel="stylesheet" href="/style.css">
<main>Fixture</main><img alt="" src="/not-allowed?private-request-marker">
<script>
console.warn('private-console-marker');
setTimeout(()=>{throw Error('private-error-marker')},0);
</script>`;
const css =
  'body {background: white} @media (prefers-color-scheme: dark) {body {background: navy; color:white}}';

async function record(page: Page, url: string, dark: boolean, signal: AbortSignal) {
  const session = await page.context().newCDPSession(page);
  const frames: Buffer[] = [];
  const first = Promise.withResolvers<void>();
  const changed = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<never>();
  const timeout = setTimeout(() => stopped.reject(Error('capture_timeout')), 4000);
  const cancel = () => stopped.reject(Error('diagnostics_cancelled'));
  void stopped.promise.catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  let overflow = false;
  const capture = ({ data, sessionId }: { data: string; sessionId: number }) => {
    void session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    if (page.url() !== url || data.length > 128 * 1024) {
      overflow = true;
      return;
    }
    if (frames.length >= 2) return;
    const bytes = Buffer.from(data, 'base64');
    if (bytes[0] !== 255 || bytes[1] !== 216) {
      overflow = true;
      return;
    }
    if (frames[0]?.equals(bytes)) return;
    frames.push(bytes);
    if (frames.length === 1) first.resolve();
    else changed.resolve();
  };
  session.on('Page.screencastFrame', capture);
  try {
    await session.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 50,
      maxWidth: 240,
      maxHeight: 320,
    });
    try {
      await Promise.race([first.promise, stopped.promise]);
      await page.emulateMedia({ colorScheme: dark ? 'light' : 'dark' });
      await Promise.race([changed.promise, stopped.promise]);
    } finally {
      await session.send('Page.stopScreencast');
    }
    assert(!overflow && page.url() === url);
    return {
      frames: frames.length,
      bytes: frames.reduce((n, frame) => n + frame.length, 0),
      stopped: true,
    };
  } finally {
    signal.removeEventListener('abort', cancel);
    clearTimeout(timeout);
    session.off('Page.screencastFrame', capture);
    frames.length = 0;
    await session.detach();
  }
}

const documents = {
  sample: html,
  layout: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="icon" href="data:,"><link rel="stylesheet" href="/style.css"><main>Layout sample</main>`,
  changed: `${html}<script>location.hash="changed"</script>`,
};
const categories = [
  'console',
  'errors',
  'network',
  'performance',
  'recording',
  'environment',
] as const;
type Category = (typeof categories)[number];
export type DiagnosticRequest = {
  target: keyof typeof documents;
  actions: readonly Category[];
  timeoutMs: number;
  device?: 'mobile' | 'desktop';
  width?: number;
  height?: number;
  scheme?: 'light' | 'dark';
  motion?: 'reduce' | 'no-preference';
  location?: 'synthetic';
};

function validate(input: DiagnosticRequest) {
  const range = (n: number, min: number, max: number) =>
    Number.isInteger(n) && n >= min && n <= max;
  if (
    !input ||
    typeof input !== 'object' ||
    Object.keys(input).some(
      (k) =>
        ![
          'target',
          'actions',
          'timeoutMs',
          'device',
          'width',
          'height',
          'scheme',
          'motion',
          'location',
        ].includes(k),
    ) ||
    typeof input.target !== 'string' ||
    !Object.hasOwn(documents, input.target) ||
    !Array.isArray(input.actions) ||
    !input.actions.length ||
    input.actions.length > categories.length ||
    new Set(input.actions).size !== input.actions.length ||
    !Array.from(input.actions).every((a) => categories.includes(a)) ||
    !range(input.timeoutMs, 1, 20000) ||
    !range(input.width === undefined ? 800 : input.width, 320, 1280) ||
    !range(input.height === undefined ? 600 : input.height, 240, 900) ||
    (input.device !== undefined && !['mobile', 'desktop'].includes(input.device)) ||
    (input.scheme !== undefined && !['light', 'dark'].includes(input.scheme)) ||
    (input.motion !== undefined && !['reduce', 'no-preference'].includes(input.motion)) ||
    (input.location !== undefined &&
      (input.location !== 'synthetic' || !input.actions.includes('environment')))
  )
    throw Error('diagnostics_arguments_invalid');
}

// No page handle or caller-defined code crosses this boundary. Each call gets its
// own browser and ephemeral offline context, even for the same fixture document.
export async function runPageDiagnostics(request: DiagnosticRequest, signal: AbortSignal) {
  const input = structuredClone(request);
  validate(input);
  const url = `${origin}/${input.target}`;
  const wants = (action: Category) => input.actions.includes(action);
  const mobile = input.device === 'mobile';
  const timeout = AbortSignal.timeout(input.timeoutMs);
  const revoked = new AbortController();
  const stop = AbortSignal.any([signal, timeout, revoked.signal]);
  const reason = () =>
    signal.aborted
      ? 'diagnostics_cancelled'
      : timeout.aborted
        ? 'diagnostics_timeout'
        : revoked.signal.aborted
          ? 'diagnostics_target_changed'
          : 'diagnostics_failed';
  if (stop.aborted) throw Error(reason());
  const browser = await chromium
    .launch({
      channel: 'chrome',
      headless: true,
      chromiumSandbox: true,
      timeout: Math.min(12000, input.timeoutMs),
    })
    .catch(() => {
      throw Error(reason());
    });
  const collect = async () => {
    stop.throwIfAborted();
    const context = await browser.newContext({
      viewport: {
        width: input.width ?? (mobile ? 390 : 800),
        height: input.height ?? (mobile ? 640 : 600),
      },
      deviceScaleFactor: mobile ? 2 : 1,
      isMobile: mobile,
      hasTouch: mobile,
      colorScheme: input.scheme ?? 'light',
      reducedMotion: input.motion ?? 'no-preference',
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
      ...(input.location ? { geolocation: { latitude: 0, longitude: 0 } } : {}),
    });
    const close = () => {
      void context.close().catch(() => {});
    };
    stop.addEventListener('abort', close, { once: true });
    try {
      stop.throwIfAborted();
      const page = await context.newPage();
      page.setDefaultTimeout(Math.min(5000, input.timeoutMs));
      const counts = { warnings: 0, errors: 0, blocked: 0 };
      const requests: { resource: 'document' | 'stylesheet'; status: number }[] = [];
      const allowed = new Set([url, style]);
      let navigated = false;
      context.on('page', () => revoked.abort());
      page.on('frameattached', () => revoked.abort());
      page.on('framenavigated', (frame) => {
        if (frame !== page.mainFrame() || frame.url() !== url || navigated) revoked.abort();
        navigated = true;
      });
      if (input.location) await context.grantPermissions(['geolocation'], { origin });
      await context.route('**/*', async (route) => {
        const req = route.request();
        const address = req.url();
        const document = address === url;
        if (
          stop.aborted ||
          req.frame() !== page.mainFrame() ||
          req.method() !== 'GET' ||
          req.resourceType() !== (document ? 'document' : 'stylesheet') ||
          !allowed.delete(address)
        ) {
          if (wants('network')) counts.blocked++;
          if (req.isNavigationRequest()) revoked.abort();
          await route.abort().catch(() => {});
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: document ? 'text/html' : 'text/css',
          body: document ? documents[input.target] : css,
        });
      });
      if (wants('network'))
        page.on('response', (response) => {
          if (response.frame() !== page.mainFrame() || requests.length >= 2) return;
          if (response.url() === url || response.url() === style)
            requests.push({
              resource: response.url() === url ? 'document' : 'stylesheet',
              status: response.status(),
            });
        });
      if (wants('console'))
        page.on('console', (message) => {
          if (message.type() === 'warning') counts.warnings++;
        });
      if (wants('errors'))
        page.on('pageerror', () => {
          counts.errors++;
        });
      await page.goto(url, { waitUntil: 'load' });
      const check = () => {
        if (page.url() !== url || !navigated || context.pages().length !== 1) revoked.abort();
        stop.throwIfAborted();
      };
      check();
      if (wants('performance') || wants('recording'))
        await page.waitForFunction(
          () => performance.getEntriesByName('first-contentful-paint').length > 0,
        );
      const environment = wants('environment')
        ? await page.evaluate(async (geo) => {
            const locationMatches = geo
              ? await new Promise<boolean>((resolve) =>
                  navigator.geolocation.getCurrentPosition(
                    (p) => resolve(p.coords.latitude === 0 && p.coords.longitude === 0),
                    () => resolve(false),
                    { timeout: 2000 },
                  ),
                )
              : undefined;
            return {
              viewport: [innerWidth, innerHeight],
              dpr: devicePixelRatio,
              touch: navigator.maxTouchPoints > 0,
              dark: matchMedia('(prefers-color-scheme:dark)').matches,
              reducedMotion: matchMedia('(prefers-reduced-motion:reduce)').matches,
              offline: !navigator.onLine,
              ...(geo ? { locationMatches } : {}),
            };
          }, !!input.location)
        : undefined;
      const performanceMetrics = wants('performance')
        ? await page.evaluate(() => {
            const timing = performance.getEntriesByType(
              'navigation',
            )[0] as PerformanceNavigationTiming;
            return {
              firstContentfulPaintMs:
                performance.getEntriesByName('first-contentful-paint')[0]!.startTime,
              domContentLoadedMs: timing.domContentLoadedEventEnd,
              loadMs: timing.loadEventEnd,
            };
          })
        : undefined;
      check();
      const recording = wants('recording')
        ? await record(page, url, input.scheme === 'dark', stop)
        : undefined;
      check();
      return {
        ...(wants('console') ? { console: { warnings: counts.warnings } } : {}),
        ...(wants('errors') ? { errors: counts.errors } : {}),
        ...(wants('network') ? { network: { requests, blocked: counts.blocked } } : {}),
        ...(environment ? { environment } : {}),
        ...(performanceMetrics ? { performance: performanceMetrics } : {}),
        ...(recording ? { recording } : {}),
      };
    } finally {
      stop.removeEventListener('abort', close);
      await context.close();
      assert.equal(browser.contexts().length, 0);
    }
  };
  const report = await collect()
    .finally(() => browser.close())
    .catch(() => {
      throw Error(reason());
    });
  if (stop.aborted) throw Error(reason());
  return report;
}
