import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';
import type {} from './tool-image-preview-browser.fixture';

const cache = resolve(import.meta.dir, '../../../.cache');
mkdirSync(cache, { recursive: true });
const artifact = mkdtempSync(join(cache, 'tool-image-preview-')),
  output = join(artifact, 'dist');
await build({
  root: resolve(import.meta.dir, '..'),
  configFile: false,
  envFile: false,
  plugins: [react(), tailwindcss()],
  base: './',
  logLevel: 'error',
  define: { __KITE_DESKTOP_TEST_DIAGNOSTICS__: 'false', 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: output,
    emptyOutDir: false,
    lib: {
      entry: join(import.meta.dir, 'tool-image-preview-browser.fixture.tsx'),
      formats: ['es'],
      fileName: 'fixture',
      cssFileName: 'fixture',
    },
    target: 'esnext',
  },
});
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const name = new URL(request.url).pathname;
    if (name === '/')
      return new Response(
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',
        { headers: { 'content-type': 'text/html' } },
      );
    if (name === '/favicon.ico') return new Response(null, { status: 204 });
    const path = resolve(output, `.${name}`);
    return path.startsWith(output + sep)
      ? new Response(Bun.file(path))
      : new Response(null, { status: 404 });
  },
});
const browser = await chromium.launch({ headless: true, channel: 'chrome', chromiumSandbox: true });
const observe = process.argv.includes('--observe')
  ? createInterface({ input: process.stdin, output: process.stdout })
  : undefined;
const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, locale: 'zh-CN' });
const errors: string[] = [],
  stages: unknown[] = [];
page.on('pageerror', (error) => errors.push(error.message));
try {
  await page.goto(server.url.toString());
  await page.waitForFunction(() => !!window.toolImageFixture);
  const checkpoint = async (stage: string) => {
    // Let the latest React/Presence change reach layout before querying CSS animations or pixels.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    // Scroll-fade timelines intentionally stay running; only wait for timed disclosure motion.
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.tool-activity-content')]
          .flatMap((element) => element.getAnimations({ subtree: true }))
          .filter((animation) => animation.timeline instanceof DocumentTimeline)
          .every(
            (animation) =>
              !Number.isFinite(Number(animation.effect?.getTiming().iterations)) ||
              animation.playState !== 'running',
          ),
      undefined,
      { timeout: 5000 },
    );
    const snapshot = await page.evaluate(() => ({
      ...window.toolImageFixture.snapshot(),
      images: document.querySelectorAll('img').length,
      busy: document.querySelectorAll('[aria-busy="true"]').length,
      retry: document.querySelectorAll('.native-user-image button[aria-label^="重试读取图片"]')
        .length,
      top: document.querySelector('.conversation-viewport')!.scrollTop,
      media: [...document.querySelectorAll('.composer-attachment-preview')].map((media) => {
        const box = media.getBoundingClientRect(),
          content = media.closest('.tool-activity-content')?.getBoundingClientRect();
        return {
          width: box.width,
          height: box.height,
          fullyVisible: !content || box.bottom <= content.bottom + 1,
        };
      }),
      sources: [...document.images].map(({ src, naturalWidth, naturalHeight }) => ({
        src,
        naturalWidth,
        naturalHeight,
      })),
    }));
    assert.ok(snapshot.images <= (snapshot.stage === 'batch' ? 10 : 1));
    assert.deepEqual(errors, []);
    for (const media of snapshot.stage !== 'user' ? snapshot.media : []) {
      assert.equal(media.width, 120);
      assert.equal(media.height, 120);
      assert.ok(media.fullyVisible);
    }
    const file = join(artifact, `${stage}.png`);
    await page.screenshot({ path: file });
    stages.push({ stage, snapshot, file });
    console.log(JSON.stringify({ ...snapshot, checkpoint: stage, file }));
    if (observe) await observe.question('观察此阶段后按 Enter 继续：');
    return snapshot;
  };
  assert.equal((await checkpoint('running')).images, 0);
  await page.evaluate(() => window.toolImageFixture.show());
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  const loading = await checkpoint('loading');
  assert.equal(loading.images, 0);
  assert.ok(loading.busy > 0);
  await page.locator('.tool-image-activity > .tool-activity-summary').click();
  await page.waitForFunction(() => window.toolImageFixture.snapshot().leases === 0);
  await page.evaluate(() => window.toolImageFixture.release());
  await page.waitForFunction(() => !document.querySelector('.native-user-image img'));
  assert.equal((await checkpoint('cancelled-preview')).images, 0);
  const expandFrames = await page.evaluate(async () => {
    const heights: number[] = [];
    const start = performance.now();
    (
      document.querySelector('.tool-image-activity > .tool-activity-summary') as HTMLElement
    ).click();
    while (performance.now() - start < 500) {
      heights.push(
        document.querySelector('.tool-activity-content')?.getBoundingClientRect().height ?? 0,
      );
      await new Promise(requestAnimationFrame);
    }
    return heights;
  });
  assert.ok(expandFrames.some((height) => height > 1 && height < 127));
  assert.equal(expandFrames.at(-1), 128);
  stages.push({ stage: 'expand-frames', heights: expandFrames });
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  await page.evaluate(() => window.toolImageFixture.release());
  await page.waitForSelector('.native-user-image img');
  const ready = await checkpoint('ready');
  assert.equal(ready.images, 1);
  assert.equal(ready.sources[0]!.naturalWidth, 512);
  assert.equal(ready.top, loading.top);
  await page
    .locator('.tool-image-activity')
    .screenshot({ path: join(artifact, 'image-tool-message.png') });
  // Observe intermediate frames, not only the final collapsed screenshot: clipping
  // must not revoke an image while a non-zero portion is still being animated.
  const collapseFrames = await page.evaluate(async () => {
    const samples: { height: number; images: number }[] = [];
    const start = performance.now();
    (
      document.querySelector('.tool-image-activity > .tool-activity-summary') as HTMLElement
    ).click();
    while (performance.now() - start < 500) {
      samples.push({
        height:
          document.querySelector('.tool-activity-content')?.getBoundingClientRect().height ?? 0,
        images: document.querySelectorAll('.native-user-image img').length,
      });
      await new Promise(requestAnimationFrame);
    }
    return samples;
  });
  assert.ok(collapseFrames.some((frame) => frame.height > 1 && frame.height < 127));
  for (const frame of collapseFrames) if (frame.height > 1) assert.equal(frame.images, 1);
  assert.equal(collapseFrames.at(-1)!.height, 0);
  assert.equal(collapseFrames.at(-1)!.images, 0);
  stages.push({ stage: 'collapse-frames', frames: collapseFrames });
  await page.waitForFunction(() => !document.querySelector('.native-user-image img'));
  assert.equal((await checkpoint('collapsed')).images, 0);
  for (let iteration = 0; iteration < 2; iteration++) {
    const frames = await page
      .locator('.tool-image-activity > .tool-activity-summary')
      .evaluate(async (button: HTMLButtonElement) => {
        const samples = [];
        const start = performance.now();
        button.click();
        do {
          await new Promise(requestAnimationFrame);
          const content = document.querySelector('.tool-activity-content');
          const disclosure = content?.getBoundingClientRect();
          const media = content
            ?.querySelector('.composer-attachment-preview')
            ?.getBoundingClientRect();
          samples.push({
            height: disclosure?.height ?? 0,
            visibleMedia: disclosure && media ? Math.max(0, disclosure.bottom - media.top) : 0,
            busy: !!content?.querySelector('[aria-busy="true"]'),
            images: content?.querySelectorAll('img').length ?? 0,
          });
        } while (performance.now() - start < 500);
        return samples;
      });
    assert.ok(frames.some((frame) => frame.height > 1 && frame.height < 127));
    assert.deepEqual(
      frames.filter(({ busy, visibleMedia, images }) => busy || (visibleMedia > 1 && images !== 1)),
      [],
    );
    stages.push({ stage: `reopened-frames-${iteration + 1}`, frames });
    const reopened = await checkpoint(`reopened-${iteration + 1}`);
    assert.deepEqual(reopened.sources, ready.sources);
    assert.deepEqual(reopened.events, ready.events);
    assert.equal(reopened.busy, 0);
    await page.locator('.tool-image-activity > .tool-activity-summary').click();
    await page.waitForFunction(() => !document.querySelector('.native-user-image img'));
  }
  await page.evaluate(() => window.toolImageFixture.show('other-session'));
  assert.equal((await checkpoint('switched')).images, 0);
  await page.evaluate(() => {
    window.toolImageFixture.corrupt(true);
    window.toolImageFixture.show();
  });
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  await page.evaluate(() => window.toolImageFixture.release());
  await page.getByRole('button', { name: '重试读取图片：scan.png' }).waitFor();
  assert.equal((await checkpoint('failed')).images, 0);
  await page.evaluate(() => window.toolImageFixture.corrupt(false));
  await page.getByRole('button', { name: '重试读取图片：scan.png' }).click();
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  await page.evaluate(() => window.toolImageFixture.release());
  await page.waitForSelector('.native-user-image img');
  assert.equal((await checkpoint('recovered')).images, 1);
  await page.evaluate(() => window.toolImageFixture.show('batch'));
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  const batchLoading = await checkpoint('batch-loading');
  assert.equal(batchLoading.media.length, 10);
  for (let index = 0; index < 10; index++) {
    await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
    await page.evaluate(() => window.toolImageFixture.release());
    await page.waitForFunction(
      (count) => document.querySelectorAll('.native-user-image img').length >= count,
      index + 1,
    );
  }
  const batch = await checkpoint('batch-ready');
  assert.equal(batch.images, 10);
  assert.equal(batch.top, batchLoading.top);
  assert.equal(batch.leases, 0);
  assert.deepEqual(
    await page
      .locator('.native-user-image img')
      .evaluateAll((images) => images.map((image) => image.getAttribute('alt'))),
    Array.from({ length: 10 }, (_, i) => `scan-${i + 1}.png`),
  );
  assert.ok(
    (await page.locator('.tool-activity-title').textContent())?.includes('已查看 10 张图像'),
  );
  await page.locator('.tool-image-activity > .tool-activity-summary').click();
  assert.equal((await checkpoint('batch-collapsed')).images, 0);
  await page.evaluate(() => window.toolImageFixture.show('failed'));
  assert.equal((await checkpoint('tool-failed')).images, 0);
  await page.evaluate(() => window.toolImageFixture.show('user'));
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  await page.evaluate(() => window.toolImageFixture.release());
  await page.waitForFunction(() => document.images[0]?.naturalWidth === 512);
  const userReady = await checkpoint('user-ready');
  const viewport = page.locator('.conversation-viewport');
  await viewport.evaluate((element) => {
    element.scrollTop = 800;
  });
  await page.waitForFunction(() => document.images.length === 0);
  const scrolledAway = await checkpoint('user-scrolled-away');
  assert.ok(scrolledAway.top > 500);
  assert.deepEqual(scrolledAway.events, userReady.events);
  await viewport.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.waitForFunction(() => document.images[0]?.naturalWidth === 512);
  const returned = await checkpoint('user-scroll-return');
  assert.equal(returned.top, userReady.top);
  assert.deepEqual(returned.sources, userReady.sources);
  assert.deepEqual(returned.events, userReady.events);
  assert.equal(returned.busy, 0);
  await page.reload();
  await page.waitForFunction(() => !!window.toolImageFixture);
  await page.evaluate(() => window.toolImageFixture.show('user'));
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  const cold = await checkpoint('user-cold-loading');
  assert.deepEqual(cold.events, ['open']);
  assert.equal(cold.images, 0);
  assert.equal(cold.busy, 1);
  await page.evaluate(() => window.toolImageFixture.release());
  await page.waitForFunction(() => document.images[0]?.naturalWidth === 512);
  const coldReady = await checkpoint('user-cold-ready');
  assert.deepEqual(coldReady.events, ['open', 'read', 'close', 'convert']);
  assert.notDeepEqual(coldReady.sources, userReady.sources);
  assert.equal((await page.evaluate(() => window.toolImageFixture.snapshot())).leases, 0);
  writeFileSync(
    join(artifact, 'report.json'),
    JSON.stringify({ browser: browser.version(), stages, errors, passed: true }, null, 2),
  );
} finally {
  observe?.close();
  await browser.close();
  server.stop(true);
}
