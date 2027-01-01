import { type Browser, chromium, type Page, type Route } from 'playwright';

const origin = 'https://diagnostics.invalid';
const target = `${origin}/sample`;
const probe = `${origin}/probe`;
const documentSource = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'">
<link rel="icon" href="data:,"><style>body{background:white;color:black}</style><main>Test page</main>
<script>
console.warn('fixture-private-warning');
addEventListener('load',()=>{throw Error('fixture-private-error')});
</script>`;
const devices = {
  phone: { width: 390, height: 640, mobile: true, deviceScaleFactor: 2 },
  tablet: { width: 768, height: 900, mobile: true, deviceScaleFactor: 1 },
  desktop: { width: 1024, height: 680, mobile: false, deviceScaleFactor: 1 },
};
const noArgs = [
  'network_unroute',
  'network_har_start',
  'network_har_stop',
  'trace_start',
  'trace_stop',
  'profiler_start',
  'profiler_stop',
  'record_start',
  'record_stop',
  'record_restart',
  'vitals',
] as const;
type Step =
  | { op: (typeof noArgs)[number] }
  | { op: 'set_device'; device: keyof typeof devices }
  | { op: 'set_viewport'; width: number; height: number }
  | { op: 'set_geo'; location: 'zero' | 'fixture' }
  | { op: 'set_offline'; offline: boolean }
  | { op: 'set_media'; scheme: 'light' | 'dark'; motion: 'reduce' | 'no-preference' }
  | { op: 'set_headers'; marker: 'alpha' | 'beta' | 'none' }
  | { op: 'network_route'; status: 202 | 404 }
  | { op: 'network_request'; id: number }
  | { op: 'network_requests'; status?: 200 | 202 | 404; clear?: boolean }
  | { op: 'console' | 'errors'; clear?: boolean };
export type BrowserDiagnosticsRequest = {
  target: 'sample';
  timeoutMs: number;
  operations: readonly Step[];
};

const invalid = (): never => {
  throw Error('diagnostics_arguments_invalid');
};
function validate(input: BrowserDiagnosticsRequest) {
  const range = (v: number, min: number, max: number) =>
    Number.isInteger(v) && v >= min && v <= max;
  if (
    !input ||
    Object.keys(input).sort().join(',') !== 'operations,target,timeoutMs' ||
    input.target !== 'sample' ||
    !range(input.timeoutMs, 1, 20000) ||
    !Array.isArray(input.operations) ||
    !input.operations.length ||
    input.operations.length > 32
  )
    invalid();
  const active = new Set<string>();
  for (const step of input.operations as readonly Step[]) {
    if (!step || typeof step !== 'object' || typeof step.op !== 'string') invalid();
    const shape = (...fields: string[]) =>
      Object.keys(step).every((k) => k === 'op' || fields.includes(k));
    switch (step.op) {
      case 'set_device':
        if (
          !shape('device') ||
          typeof step.device !== 'string' ||
          !Object.hasOwn(devices, step.device)
        )
          invalid();
        break;
      case 'set_viewport':
        if (
          !shape('width', 'height') ||
          !range(step.width, 320, 1280) ||
          !range(step.height, 240, 900)
        )
          invalid();
        break;
      case 'set_geo':
        if (!shape('location') || !['zero', 'fixture'].includes(step.location)) invalid();
        break;
      case 'set_media':
        if (
          !shape('scheme', 'motion') ||
          !['light', 'dark'].includes(step.scheme) ||
          !['reduce', 'no-preference'].includes(step.motion)
        )
          invalid();
        break;
      case 'set_offline':
        if (!shape('offline') || typeof step.offline !== 'boolean') invalid();
        break;
      case 'set_headers':
        if (!shape('marker') || !['alpha', 'beta', 'none'].includes(step.marker)) invalid();
        break;
      case 'network_route':
        if (!shape('status') || ![202, 404].includes(step.status) || active.has('route')) invalid();
        active.add('route');
        break;
      case 'network_unroute':
        if (!shape() || !active.delete('route')) invalid();
        break;
      case 'network_request':
        if (!shape('id') || !range(step.id, 1, 32)) invalid();
        break;
      case 'network_requests':
        if (
          !shape('status', 'clear') ||
          (step.status !== undefined && ![200, 202, 404].includes(step.status)) ||
          (step.clear !== undefined && typeof step.clear !== 'boolean')
        )
          invalid();
        break;
      case 'console':
      case 'errors':
        if (!shape('clear') || (step.clear !== undefined && typeof step.clear !== 'boolean'))
          invalid();
        break;
      default: {
        if (!shape() || !noArgs.includes(step.op)) invalid();
        if (step.op === 'vitals') break;
        const group = step.op.slice(0, step.op.lastIndexOf('_'));
        if (step.op.endsWith('_start')) {
          if (active.has(group)) invalid();
          active.add(group);
        } else if (!active.has(group)) invalid();
        else if (step.op.endsWith('_stop')) active.delete(group);
      }
    }
  }
  if (active.size) invalid();
}

type Entry = {
  id: number;
  method: 'GET';
  resource: 'probe';
  status: number;
  marker: 'alpha' | 'beta' | 'none';
  durationMs: number;
};
function harEntry(item: Entry, startedDateTime: string, responseBytes: number) {
  // Chromium receives a synthetic fulfilled response, with no wire protocol
  // or network headers to serialize. Only fixed request identity is retained.
  const common = { httpVersion: '', cookies: [], headers: [], headersSize: -1 };
  return {
    startedDateTime,
    time: item.durationMs,
    request: { ...common, method: item.method, url: probe, queryString: [], bodySize: 0 },
    response: {
      ...common,
      status: item.status,
      statusText: '',
      redirectURL: '',
      bodySize: responseBytes,
      content: { size: responseBytes, mimeType: 'text/plain' },
    },
    cache: {},
    timings: { send: 0, wait: item.durationMs, receive: 0 },
  };
}

function createNetwork(page: Page, guard: () => void) {
  const context = page.context();
  let rule: ((route: Route) => Promise<void>) | undefined;
  let currentMarker: Entry['marker'] = 'none';
  let id = 0;
  const history: Entry[] = [];
  // A minimal HAR 1.2 log is assembled directly from completed probe
  // observations. Never enable an unfiltered file-backed HAR recorder.
  let archive: ReturnType<typeof harEntry>[] | undefined;
  let seenDocument = false;
  const baseline = async (route: Route) => {
    const req = route.request();
    if (req.frame() !== page.mainFrame() || req.method() !== 'GET') return route.abort();
    if (req.url() === target && !seenDocument && req.resourceType() === 'document') {
      seenDocument = true;
      return route.fulfill({ contentType: 'text/html', body: documentSource });
    }
    if (req.url() === probe && req.resourceType() === 'fetch')
      return route.fulfill({ status: 200, body: 'ok', contentType: 'text/plain' });
    return route.abort();
  };
  async function sample(expected: number) {
    guard();
    const startedDateTime = new Date().toISOString();
    const response = page.waitForResponse(
      (r) => r.url() === probe && r.frame() === page.mainFrame(),
    );
    const [reply, observed] = await Promise.all([
      response,
      page.evaluate(async () => {
        const result = await fetch('/probe', {
          credentials: 'omit',
          redirect: 'error',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
        });
        return { status: result.status, size: (await result.arrayBuffer()).byteLength };
      }),
    ]);
    const request = reply.request();
    const { status, size } = observed;
    const marker = (await request.headerValue('x-kite-fixture')) ?? 'none';
    guard();
    if (
      marker !== currentMarker ||
      request.method() !== 'GET' ||
      status !== expected ||
      reply.status() !== expected
    )
      throw Error();
    const entry: Entry = {
      id: ++id,
      method: 'GET',
      resource: 'probe',
      status,
      marker: currentMarker,
      durationMs: Math.max(0, Math.round(request.timing().responseEnd)),
    };
    history.push(entry);
    archive?.push(harEntry(entry, startedDateTime, size));
    return entry;
  }
  let status = 200;
  return {
    install: () => context.route('**/*', baseline),
    async apply(step: Step) {
      switch (step.op) {
        case 'set_headers':
          currentMarker = step.marker;
          await context.setExtraHTTPHeaders(
            step.marker === 'none' ? {} : { 'x-kite-fixture': step.marker },
          );
          return sample(status);
        case 'network_route':
          status = step.status;
          rule = async (route) => {
            const request = route.request();
            if (
              request.frame() !== page.mainFrame() ||
              request.url() !== probe ||
              request.method() !== 'GET' ||
              request.resourceType() !== 'fetch'
            )
              return route.abort();
            await route.fulfill({ status: step.status, body: 'test', contentType: 'text/plain' });
          };
          await page.route(probe, rule);
          return sample(status);
        case 'network_unroute':
          if (!rule) throw Error();
          await page.unroute(probe, rule);
          rule = undefined;
          status = 200;
          return sample(status);
        case 'network_requests': {
          const entries = history.filter(
            (e) => step.status === undefined || step.status === e.status,
          );
          if (step.clear) history.length = 0;
          return { entries, cleared: !!step.clear };
        }
        case 'network_request': {
          const entry = history.find((e) => e.id === step.id);
          if (!entry) throw Error();
          return entry;
        }
        case 'network_har_start':
          archive = [];
          return { active: true };
        case 'network_har_stop': {
          if (!archive) throw Error();
          const log = {
            version: '1.2',
            creator: { name: 'Kite fixture', version: '1' },
            entries: archive,
          };
          const count = log.entries.length;
          const statuses = log.entries.map((e) => e.response.status);
          archive = undefined;
          return {
            stopped: true,
            count,
            statuses,
            harBytes: Buffer.byteLength(JSON.stringify({ log })),
          };
        }
        default:
          throw Error();
      }
    },
  };
}

async function instruments(browser: Browser, page: Page, guard: () => void, signal: AbortSignal) {
  const local = await page.context().newCDPSession(page);
  const dedicated = await browser.newBrowserCDPSession();
  let tracing = false,
    profiling = false,
    recording = false,
    serial = 0;
  let events = 0,
    frames = 0,
    bytes = 0,
    overflow = false;
  let frameReady = Promise.withResolvers<void>();
  let flushed = Promise.withResolvers<boolean>();
  dedicated.on('Tracing.dataCollected', (batch) => {
    if (tracing) events += batch.value.length;
  });
  dedicated.on('Tracing.tracingComplete', (result) => flushed.resolve(!result.dataLossOccurred));
  local.on('Page.screencastFrame', (event) => {
    void local.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
    if (!recording) return;
    if (page.url() !== target || event.data.length > 128 * 1024 || frames >= 120) {
      overflow = true;
      return;
    }
    if (!event.data.startsWith('/9j/')) {
      overflow = true;
      return;
    }
    frames++;
    bytes += Buffer.byteLength(event.data, 'base64');
    frameReady.resolve();
  });
  const interrupted = Promise.withResolvers<never>();
  void interrupted.promise.catch(() => {});
  const abort = () => interrupted.reject(Error());
  signal.addEventListener('abort', abort, { once: true });
  const wait = async <T>(operation: Promise<T>) => {
    guard();
    return Promise.race([operation, interrupted.promise]);
  };
  async function startRecord() {
    frames = 0;
    bytes = 0;
    overflow = false;
    frameReady = Promise.withResolvers<void>();
    recording = true;
    await local.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 45,
      maxWidth: 240,
      maxHeight: 240,
    });
    await wait(frameReady.promise);
    return { generation: ++serial, active: true };
  }
  async function stopRecord() {
    await local.send('Page.stopScreencast');
    recording = false;
    if (overflow || !frames) throw Error();
    return { generation: serial, stopped: true, frames, bytes };
  }
  return {
    async apply(step: Step) {
      switch (step.op) {
        case 'record_start':
          return startRecord();
        case 'record_stop':
          return stopRecord();
        case 'record_restart': {
          const previous = await stopRecord();
          guard();
          return { previous, ...(await startRecord()) };
        }
        case 'trace_start':
          flushed = Promise.withResolvers<boolean>();
          events = 0;
          tracing = true;
          await dedicated.send('Tracing.start', {
            categories: '-*,blink.user_timing,devtools.timeline',
            transferMode: 'ReportEvents',
            options: 'record-until-full',
          });
          await page.evaluate(() => performance.mark('fixture-start'));
          return { active: true, scope: 'isolated_browser' };
        case 'trace_stop':
          await dedicated.send('Tracing.end');
          if (!(await wait(flushed.promise))) throw Error();
          tracing = false;
          return { stopped: true, scope: 'isolated_browser', events };
        case 'profiler_start':
          await local.send('Profiler.enable');
          await local.send('Profiler.start');
          profiling = true;
          await page.evaluate(() => {
            const start = performance.now();
            let i = 0;
            while (performance.now() - start < 20) i++;
            return i > 0;
          });
          return { active: true, scope: 'page' };
        case 'profiler_stop': {
          const { profile } = await local.send('Profiler.stop');
          profiling = false;
          await local.send('Profiler.disable');
          return {
            stopped: true,
            scope: 'page',
            samples: profile.samples?.length ?? 0,
            nodes: profile.nodes.length,
            durationUs: Math.round(profile.endTime - profile.startTime),
          };
        }
        default:
          throw Error();
      }
    },
    async close() {
      signal.removeEventListener('abort', abort);
      if (!signal.aborted) {
        if (recording) await local.send('Page.stopScreencast').catch(() => {});
        if (profiling) await local.send('Profiler.stop').catch(() => {});
        if (tracing) await dedicated.send('Tracing.end').catch(() => {});
      }
      await Promise.allSettled([local.detach(), dedicated.detach()]);
    },
    local,
  };
}

async function collect(
  browser: Browser,
  steps: readonly Step[],
  stop: AbortSignal,
  revoke: () => void,
) {
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: 'block',
    acceptDownloads: false,
    viewport: { width: 800, height: 600 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  let loaded = false;
  const guard = () => {
    if (!loaded || page.url() !== target || context.pages().length !== 1 || page.isClosed())
      revoke();
    stop.throwIfAborted();
  };
  context.on('page', revoke);
  page.on('frameattached', revoke);
  page.on('framenavigated', (frame) => {
    if (loaded || frame !== page.mainFrame() || frame.url() !== target) revoke();
    loaded = true;
  });
  let warnings = 0,
    errors = 0;
  if (steps.some((s) => s.op === 'console'))
    page.on('console', (m) => {
      if (m.type() === 'warning') warnings++;
    });
  if (steps.some((s) => s.op === 'errors')) page.on('pageerror', () => errors++);
  const network = createNetwork(page, guard);
  await network.install();
  await page.goto(target, { waitUntil: 'load' });
  guard();
  const resources = await instruments(browser, page, guard, stop);
  const receipts: { op: Step['op']; result: unknown }[] = [];
  let device = devices.desktop;
  async function apply(step: Step) {
    switch (step.op) {
      case 'set_device':
      case 'set_viewport': {
        device =
          step.op === 'set_device'
            ? devices[step.device]
            : { ...device, width: step.width, height: step.height };
        await resources.local.send('Emulation.setDeviceMetricsOverride', device);
        await resources.local.send('Emulation.setTouchEmulationEnabled', {
          enabled: device.mobile,
        });
        return page.evaluate(() => ({
          width: innerWidth,
          height: innerHeight,
          dpr: devicePixelRatio,
          touch: navigator.maxTouchPoints > 0,
        }));
      }
      case 'set_geo': {
        const point =
          step.location === 'fixture'
            ? { latitude: 1, longitude: 2 }
            : { latitude: 0, longitude: 0 };
        await context.grantPermissions(['geolocation'], { origin });
        await context.setGeolocation(point);
        const matches = await page.evaluate(
          (expected) =>
            new Promise<boolean>((resolve) =>
              navigator.geolocation.getCurrentPosition(
                (p) =>
                  resolve(
                    p.coords.latitude === expected.latitude &&
                      p.coords.longitude === expected.longitude,
                  ),
                () => resolve(false),
                { maximumAge: 0, timeout: 2000 },
              ),
            ),
          point,
        );
        if (!matches) throw Error();
        return { location: step.location, matches };
      }
      case 'set_offline':
        await context.setOffline(step.offline);
        await page.waitForFunction((value) => !navigator.onLine === value, step.offline);
        return { offline: await page.evaluate(() => !navigator.onLine) };
      case 'set_media':
        await page.emulateMedia({ colorScheme: step.scheme, reducedMotion: step.motion });
        return page.evaluate(() => ({
          dark: matchMedia('(prefers-color-scheme: dark)').matches,
          reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        }));
      case 'console':
      case 'errors': {
        const count = step.op === 'console' ? warnings : errors;
        if (step.clear) {
          if (step.op === 'console') warnings = 0;
          else errors = 0;
        }
        return { count, cleared: !!step.clear };
      }
      case 'vitals':
        await page.waitForFunction(
          () => performance.getEntriesByName('first-contentful-paint').length > 0,
        );
        return page.evaluate(() => {
          const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
          return {
            firstContentfulPaintMs:
              performance.getEntriesByName('first-contentful-paint')[0]!.startTime,
            domContentLoadedMs: nav.domContentLoadedEventEnd,
            loadMs: nav.loadEventEnd,
            resourceCount: performance.getEntriesByType('resource').length,
          };
        });
      default:
        return step.op === 'set_headers' || step.op.startsWith('network_')
          ? network.apply(step)
          : resources.apply(step);
    }
  }
  try {
    for (const step of steps) {
      guard();
      const result = await apply(step);
      guard();
      receipts.push({ op: step.op, result });
    }
    return receipts;
  } finally {
    await resources.close();
    await context.close();
  }
}

// A closed test-only batch. No user-supplied document, route, URL, path,
// network header or code is accepted. The outer block route stays installed
// during online emulation; unroute removes only the synthetic probe override.
export async function runBrowserDiagnostics(
  request: BrowserDiagnosticsRequest,
  signal: AbortSignal,
) {
  const input = structuredClone(request);
  validate(input);
  const deadline = AbortSignal.timeout(input.timeoutMs);
  const revoked = new AbortController();
  const stop = AbortSignal.any([signal, deadline, revoked.signal]);
  const reason = () =>
    signal.aborted
      ? 'diagnostics_cancelled'
      : deadline.aborted
        ? 'diagnostics_timeout'
        : revoked.signal.aborted
          ? 'diagnostics_target_changed'
          : 'diagnostics_failed';
  if (stop.aborted) throw Error(reason());
  const browser = await chromium
    .launch({
      headless: true,
      channel: 'chrome',
      chromiumSandbox: true,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
      timeout: Math.min(input.timeoutMs, 12000),
    })
    .catch(() => {
      throw Error(reason());
    });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= browser.close());
  const cancel = () => {
    void close().catch(() => {});
  };
  stop.addEventListener('abort', cancel, { once: true });
  try {
    stop.throwIfAborted();
    const receipts = await collect(browser, input.operations, stop, () => revoked.abort());
    await close();
    stop.throwIfAborted();
    if (browser.isConnected()) throw Error();
    return { receipts, closed: true };
  } catch {
    throw Error(reason());
  } finally {
    stop.removeEventListener('abort', cancel);
    await close();
  }
}
