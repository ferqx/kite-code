import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { createBrowserGrantRequestId } from '../../../service/src/desktop-browser-authorization';
import {
  type BrowserPagePort,
  NativeBrowserPageHost,
  serializeBrowserPageFailure,
} from '../../electron/browser-page-host';
import { captureBrowserPageImage, pageImageOptions } from '../../electron/browser-page-image';

for (const dpr of [1, 1.25, 1.5])
  test(`offline Chrome at ${dpr}x captures the original long painted layer without moving the viewport and rejects culled tails`, async () => {
    const browser = await chromium.launch({
      channel: 'chrome',
      args: [`--force-device-scale-factor=${dpr}`],
      headless: true,
      chromiumSandbox: true,
      timeout: 12000,
    });
    try {
      const page = await browser.newPage({
        offline: true,
        deviceScaleFactor: dpr,
        viewport: { width: 640, height: 420 },
      });
      const cdp = await page.context().newCDPSession(page);
      const { frameTree } = await cdp.send('Page.getFrameTree');
      const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
        frameId: frameTree.frame.id,
        worldName: 'test.long',
      });
      const bridge = new EventEmitter();
      cdp.on('LayerTree.layerTreeDidChange', (payload) =>
        bridge.emit('message', {}, 'LayerTree.layerTreeDidChange', payload),
      );
      const calls: string[] = [];
      let mutate = false,
        active = true,
        revoke = false,
        missingTail = false;
      const surface = {
        async executeJavaScriptInIsolatedWorld(_id: number, scripts: { code: string }[]) {
          const result = await cdp.send('Runtime.evaluate', {
            expression: scripts[0]!.code,
            contextId: executionContextId,
            returnByValue: true,
          });
          if (result.exceptionDetails) throw Error('isolated observation failed');
          return result.result.value;
        },
        debugger: Object.assign(bridge, {
          async sendCommand(method: string, params: Record<string, unknown>) {
            calls.push(method);
            if (method === 'Page.captureScreenshot')
              expect(params).toEqual({
                format: 'png',
                fromSurface: true,
                captureBeyondViewport: false,
              });
            const result = await cdp.send(method as never, params as never);
            if (missingTail && method === 'LayerTree.snapshotCommandLog') {
              const log = (result as { commandLog: Array<{ params: { y?: number } }> }).commandLog;
              return { commandLog: log.filter((entry) => (entry.params.y ?? 0) < 1800) };
            }
            if (method === 'LayerTree.makeSnapshot') {
              if (mutate)
                await page.evaluate(() =>
                  document.body.appendChild(document.createElement('div')).remove(),
                );
              if (revoke) active = false;
            }
            return result;
          },
        }),
      } as unknown as Parameters<typeof captureBrowserPageImage>[0];
      const images = {
        createFromBuffer: (bytes: Buffer) => ({
          getSize: () => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }),
          isEmpty: () => false,
          toPNG: () => bytes,
        }),
      } as unknown as Parameters<typeof captureBrowserPageImage>[1];
      const capture = () =>
        captureBrowserPageImage(surface, images, { kind: 'full', format: 'png' }, () => active);
      async function load(height: number, extra = '') {
        await page.setContent(
          `<!doctype html><style>*{margin:0}main{height:${height}px;background:rgb(232,236,242)}footer{height:120px;background:rgb(24,72,152)}</style><main>TOP</main><footer>END</footer>${extra}`,
        );
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
      }
      await load(1800);
      await page.evaluate(() => {
        const idle = document.createElement('div');
        idle.style.cssText =
          'all:initial;position:fixed;top:0;left:0;width:0;height:0;pointer-events:none;display:block;z-index:2147483647';
        idle.attachShadow({ mode: 'open' });
        document.documentElement.append(idle);
      });
      await page.evaluate(() => {
        const events: string[] = [];
        Object.assign(window, { events });
        for (const name of [
          'resize',
          'scroll',
          'blur',
          'focus',
          'focusin',
          'focusout',
          'input',
          'change',
        ])
          window.addEventListener(name, () => events.push(name), true);
      });
      const facts = () =>
        page.evaluate(() => [
          innerWidth,
          innerHeight,
          scrollX,
          scrollY,
          document.activeElement?.tagName,
          document.querySelector('footer')!.getBoundingClientRect().top,
          (window as unknown as { events: string[] }).events,
        ]);
      const before = await facts();
      const result = await capture();
      expect(result).toMatchObject({ width: 640, height: 1920, mediaType: 'image/png' });
      const bytes = Buffer.from(result.data, 'base64');
      expect(bytes.length).toBeLessThanOrEqual(4194304);
      const { data, info } = await sharp(bytes)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(info).toMatchObject({ width: 640, height: 1920 });
      const pixel = (y: number) => [...data.subarray((y * 640 + 400) * 3, (y * 640 + 400) * 3 + 3)];
      expect(pixel(1799)).toEqual([232, 236, 242]);
      expect(pixel(1800)).toEqual([24, 72, 152]);
      expect(pixel(1919)).toEqual([24, 72, 152]);
      expect(await facts()).toEqual(before);
      expect(calls.filter((c) => c === 'LayerTree.releaseSnapshot')).toHaveLength(2);
      expect(bridge.listenerCount('message')).toBe(0);
      missingTail = true;
      expect(
        await capture().then(
          () => '',
          (e: Error) => e.message,
        ),
      ).toBe('browser_page_image_blocked');
      missingTail = false;
      mutate = true;
      expect(
        await capture().then(
          () => false,
          () => true,
        ),
      ).toBe(true);
      mutate = false;
      revoke = true;
      expect(
        await capture().then(
          () => false,
          () => true,
        ),
      ).toBe(true);
      revoke = false;
      active = true;
      expect(bridge.listenerCount('message')).toBe(0);
      expect(calls.filter((c) => c === 'LayerTree.releaseSnapshot').length).toBe(
        calls.filter((c) => c === 'LayerTree.makeSnapshot').length,
      );
      await load(7900);
      const tail = await capture().catch(() => null);
      if (tail) {
        const last = await sharp(Buffer.from(tail.data, 'base64'))
          .extract({ left: 200, top: 8019, width: 1, height: 1 })
          .removeAlpha()
          .raw()
          .toBuffer();
        expect([...last]).toEqual([24, 72, 152]);
      }
      for (const extra of [
        '<input type=password>',
        '<div style="position:fixed;top:0">overlay</div>',
        '<iframe></iframe>',
        '<canvas></canvas>',
      ]) {
        await load(1800, extra);
        expect(
          await capture().then(
            () => false,
            () => true,
          ),
        ).toBe(true);
      }
      await load(8100);
      expect(
        await capture().then(
          () => false,
          () => true,
        ),
      ).toBe(true);
      await load(1800);
      await page.evaluate(() => scrollTo(0, 200));
      expect(
        await capture().then(
          () => false,
          () => true,
        ),
      ).toBe(true);
      expect(await page.evaluate(() => scrollY)).toBe(200);
    } finally {
      await browser.close();
    }
  }, 45000);

async function fixture() {
  const host = new NativeBrowserPageHost();
  const scope = { storeId: 'store', sessionId: 'session' };
  const state = { url: 'https://image.invalid/test', title: 'Sample' };
  const port: BrowserPagePort = {
    id: 'tab',
    scope,
    alive: () => true,
    attach() {},
    detach: () => true,
    async send() {
      throw Error('generic CDP');
    },
    async typingCursor() {
      return null;
    },
    onEvent: () => () => {},
    decorate() {},
    changed() {},
    async capture() {
      throw Error('preview');
    },
    captureMeta: () => null,
  };
  host.add(port);
  host.configureGrantContext({
    selectedScope: () => ({ ...scope, generation: 1, viewSelection: 1 }),
    describe: () => state,
    create() {
      throw Error('create');
    },
    close() {
      throw Error('close');
    },
  });
  const grantId = createBrowserGrantRequestId();
  await host.request({
    op: 'prepareGrant',
    requestId: grantId,
    ...scope,
    executionId: 'tool',
    browserId: 'browser',
    url: state.url,
  });
  await host.request({
    op: 'commitGrant',
    requestId: grantId,
    executionId: 'tool',
    authorizationDigest: 'a'.repeat(64),
  });
  const { leaseId } = (await host.request({
    op: 'acquire',
    ...scope,
    executionId: 'job',
    browserId: 'browser',
    grantId,
    grantExecutionId: 'tool',
  })) as { leaseId: string };
  await host.request({ op: 'confirm', leaseId });
  return { host, port, state, base: { leaseId, expectedNavigation: 0 } };
}

test('page image reads use only the retained active site and cannot mint input proof', async () => {
  const { host, base, port, state } = await fixture();
  const request = { ...base, op: 'pageImage', kind: 'full' };
  let calls = 0;
  port.pageImage = async (options, current) => {
    calls++;
    expect(options).toEqual({ kind: 'full', format: 'png' });
    expect(current()).toBe(true);
    return { data: 'aW1hZ2U=', width: 42, height: 23, mediaType: 'image/png' };
  };
  for (const patch of [
    { kind: 'other' },
    { quality: 80 },
    { format: 'jpeg', quality: 0 },
    { format: 'jpeg', quality: 101 },
    { clip: {} },
    { url: state.url },
    { expectedNavigation: 1 },
  ])
    await expect(host.request({ ...request, ...patch })).rejects.toThrow();
  expect(calls).toBe(0);
  expect(await host.request(request)).toEqual({
    data: 'aW1hZ2U=',
    width: 42,
    height: 23,
    mediaType: 'image/png',
    url: state.url,
    navigation: 0,
  });
  state.url = 'https://other.invalid/';
  await expect(host.request(request)).rejects.toThrow('site_permission_revoked');
  expect(calls).toBe(1);
});
test('navigation during transfer or image capture keeps the original dispatch classification', async () => {
  for (const kind of ['upload', 'download', 'annotated']) {
    const { host, base, port } = await fixture();
    const request =
      kind === 'annotated'
        ? { ...base, op: 'pageImage', kind }
        : { ...base, op: 'pageTransfer', kind, backendNodeId: 5 };
    port.transfer = async (_input, current, dispatched) => {
      expect(current()).toBe(true);
      dispatched();
      host.navigate(port.id);
      expect(current()).toBe(false);
      return {};
    };
    port.pageImage = async (_input, current) => {
      host.navigate(port.id);
      expect(current()).toBe(false);
      return { data: 'abc', width: 1, height: 1, mediaType: 'image/png' };
    };
    const failure = await host.request(request).catch((error) => error);
    expect(serializeBrowserPageFailure(failure, request)?.kind).toBe(
      kind === 'upload' ? 'effect_unknown' : 'read_failed',
    );
  }
});

test('offline Chrome uses the unmodified surface, refusing reflow, sensitive controls and transient mutations', async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    chromiumSandbox: true,
    timeout: 12000,
  });
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 640, height: 420 } });
    const session = await page.context().newCDPSession(page);
    const { frameTree } = await session.send('Page.getFrameTree');
    const { executionContextId } = await session.send('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id,
      worldName: 'test.image',
    });
    let captures = 0,
      mutate = false;
    const surface = {
      async executeJavaScriptInIsolatedWorld(_id: number, scripts: { code: string }[]) {
        const reply = await session.send('Runtime.evaluate', {
          expression: scripts[0]!.code,
          contextId: executionContextId,
          returnByValue: true,
        });
        if (reply.exceptionDetails) throw Error('isolated check failed');
        return reply.result.value;
      },
      debugger: {
        async sendCommand(method: 'Page.captureScreenshot', params: Record<string, unknown>) {
          expect(params).toEqual({
            format: 'png',
            fromSurface: true,
            captureBeyondViewport: false,
          });
          captures++;
          const result = await session.send(method, params);
          if (mutate)
            await page.evaluate(() => {
              document.body.appendChild(document.createElement('input')).remove();
            });
          return result;
        },
      },
    } as unknown as Parameters<typeof captureBrowserPageImage>[0];
    // The Electron-only bitmap codec is a test double. Chromium performs the
    // real layout, isolated checks, observation and screenshot operations.
    let marked = false;
    const image = {
      getSize: () => ({ width: 640, height: 420 }),
      isEmpty: () => false,
      toBitmap: () => Buffer.alloc(640 * 420 * 4),
      toPNG: () => Buffer.from('png'),
      toJPEG: (quality: number) => Buffer.from(String(quality)),
    };
    const images = {
      createFromBuffer: () => image,
      createFromBitmap: (bytes: Buffer) => {
        marked = bytes.some((b) => b !== 0);
        return image;
      },
    } as unknown as Parameters<typeof captureBrowserPageImage>[1];
    const run = (kind: string, format = 'png') =>
      captureBrowserPageImage(surface, images, pageImageOptions({ kind, format })!, () => true);
    await page.setContent('<!doctype html><button>Sample</button><div id="idle"></div>');
    await page.locator('#idle').evaluate((el) => {
      el.attachShadow({ mode: 'open' });
    });
    const painted = () =>
      page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    await painted();
    const before = await page.content();
    expect(await run('full')).toMatchObject({ width: 640, height: 420, mediaType: 'image/png' });
    expect(await run('annotated', 'jpeg')).toMatchObject({
      mediaType: 'image/jpeg',
      annotations: [{ role: 'button', index: 1 }],
    });
    expect(marked).toBe(true);
    expect(await page.content()).toBe(before);
    expect(await page.evaluate(() => [innerWidth, innerHeight, scrollX, scrollY])).toEqual([
      640, 420, 0, 0,
    ]);
    mutate = true;
    expect(
      await run('full').then(
        () => '',
        (e: Error) => e.message,
      ),
    ).toContain('read_stale');
    mutate = false;
    await page.setContent('<div style="height:1200px"></div>');
    await painted();
    const viewport = await captureBrowserPageImage(
      surface,
      images,
      { kind: 'viewport', format: 'jpeg', quality: 72 },
      () => true,
    );
    expect(viewport).toEqual({
      data: Buffer.from('72').toString('base64'),
      width: 640,
      height: 420,
      mediaType: 'image/jpeg',
    });
    const previous = captures;
    for (const body of [
      '<div style="height:1200px"></div>',
      '<input type=password>',
      '<input value="private">',
      '<iframe></iframe>',
      '<canvas></canvas>',
    ]) {
      await page.setContent(body);
      expect(
        await run('full').then(
          () => '',
          (e: Error) => e.message,
        ),
      ).toContain('image_blocked');
    }
    expect(captures).toBe(previous);
  } finally {
    await browser.close();
  }
}, 40000);
