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
const browser = await chromium.launch({
  headless: true,
  channel: 'chrome',
  chromiumSandbox: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});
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
      images: document.querySelectorAll('img:not(.generated-image-thumbnails img)').length,
      thumbnails: document.querySelectorAll('.generated-image-thumbnails img').length,
      cards: document.querySelectorAll('.generated-image').length,
      progress: document.querySelector('.image-generation-progress')?.getAttribute('aria-valuenow'),
      badge: document.querySelector('.image-generation-badge')?.textContent,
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
    assert.ok(
      snapshot.images <=
        (snapshot.stage === 'batch' ? 10 : snapshot.stage.startsWith('generation-set') ? 6 : 1),
    );
    assert.deepEqual(errors, []);
    for (const media of snapshot.stage !== 'user' && !snapshot.stage.startsWith('generat')
      ? snapshot.media
      : []) {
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
  if (process.argv.includes('--mcp-only')) {
    const settle = async () => {
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.tool-activity-content')]
          .flatMap((el) => el.getAnimations({ subtree: true }))
          .filter((a) => a.timeline instanceof DocumentTimeline)
          .every(
            (a) =>
              a.playState !== 'running' ||
              !Number.isFinite(Number(a.effect?.getTiming().iterations)),
          ),
      );
    };
    const open = async () => {
      const summary = page.locator('button.tool-activity-summary').first();
      await summary.waitFor();
      if ((await summary.getAttribute('aria-expanded')) === 'false') await summary.click();
      await settle();
      return summary;
    };
    const preview = async (index: number) => {
      const card = page.locator('.native-user-image').nth(index);
      await card.scrollIntoViewIfNeeded();
      await page.waitForFunction(
        (i) =>
          window.toolImageFixture.snapshot().pending >= 1 ||
          !!document.querySelectorAll('.native-user-image')[i]?.querySelector('img'),
        index,
        { timeout: 5000 },
      );
      for (let n = 0; n < 5 && !(await card.locator('img').count()); n++) {
        await page.evaluate(() => {
          while (window.toolImageFixture.snapshot().pending) window.toolImageFixture.release();
        });
        await page.waitForFunction(
          (i) =>
            window.toolImageFixture.snapshot().pending >= 1 ||
            !!document.querySelectorAll('.native-user-image')[i]?.querySelector('img'),
          index,
          { timeout: 5000 },
        );
      }
      assert.equal(await card.locator('img').count(), 1);
      assert.ok(
        await card.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth > 0),
      );
    };
    for (const width of [960, 320]) {
      await page.setViewportSize({ width, height: 760 });
      await page.evaluate(() => window.toolImageFixture.show('mcp-images'));
      const summary = await open();
      await page.locator('.native-user-image').first().waitFor();
      await preview(0);
      await preview(1);
      await page.locator('.native-user-image').first().scrollIntoViewIfNeeded();
      await settle();
      const layout = await page.evaluate(() => {
        const card = document.querySelector('.tool-mcp-result')!;
        const image = document.querySelector('.native-user-image')!;
        const detail = card.closest('.tool-activity-content');
        return {
          imageInside: !!detail?.contains(image),
          cardX: card.getBoundingClientRect().left,
          imageX: image.getBoundingClientRect().left,
          cardRight: card.getBoundingClientRect().right,
          attachmentRight: image.getBoundingClientRect().right,
          preWrap: getComputedStyle(card.querySelector('pre')!).overflowWrap,
          bodyWidth: document.documentElement.scrollWidth,
          preWidth: card.querySelector('pre')!.scrollWidth,
          preClient: card.querySelector('pre')!.clientWidth,
          attachments: document.querySelectorAll('.native-user-image').length,
        };
      });
      await page.screenshot({ path: join(artifact, `mcp-${width}.png`) });
      console.log(JSON.stringify({ width, layout }));
      assert.equal(layout.imageInside, true);
      assert.ok(Math.abs(layout.cardX - layout.imageX) <= 1);
      assert.ok(layout.attachmentRight <= layout.cardRight + 1);
      assert.ok(layout.attachmentRight <= width);
      assert.equal(layout.preWrap, 'anywhere');
      assert.ok(layout.bodyWidth <= width);
      assert.ok(layout.preWidth <= layout.preClient + 1);
      assert.equal(layout.attachments, 2);
      assert.equal(await page.locator('.generated-image').count(), 0);
      await summary.scrollIntoViewIfNeeded();
      await summary.click();
      await settle();
      await page.waitForFunction(() => !document.querySelector('.native-user-image'));
      assert.equal(await summary.getAttribute('aria-expanded'), 'false');
      await page.evaluate(() => {
        while (window.toolImageFixture.snapshot().pending) window.toolImageFixture.release();
      });
      await summary.click();
      await settle();
      await page.locator('.native-user-image').first().waitFor();
      assert.equal(await page.locator('.native-user-image').count(), 2);
      await summary.scrollIntoViewIfNeeded();
      await summary.click();
      await settle();
      await page.waitForFunction(() => !document.querySelector('.native-user-image'));
      await page.evaluate(() => {
        while (window.toolImageFixture.snapshot().pending) window.toolImageFixture.release();
      });
    }
    await page.evaluate(() => window.toolImageFixture.show('mcp-image-only'));
    await open();
    assert.equal(await page.locator('.tool-result-attachments .native-user-image').count(), 2);
    await page.evaluate(() => window.toolImageFixture.show('mcp-resource-group'));
    await page.setViewportSize({ width: 960, height: 760 });
    await open();
    const items = page.locator('.tool-activity-aggregate .tool-activity-summary');
    assert.ok((await items.count()) >= 3);
    const resource = items.nth(1);
    if ((await resource.getAttribute('aria-expanded')) === 'false') await resource.click();
    await settle();
    assert.equal(await page.locator('.tool-result-attachments').count(), 1);
    assert.equal(await page.locator('.tool-result-attachments .native-user-image').count(), 2);
    if ((await items.nth(2).getAttribute('aria-expanded')) === 'false') await items.nth(2).click();
    await settle();
    assert.equal(await page.locator('.tool-result-attachments').count(), 1);
    assert.ok(
      (await page.locator('.tool-activity-aggregate').innerText()).includes(
        'Ordinary tool result without an attachment',
      ),
    );
    await resource.click();
    await settle();
    await page.waitForFunction(() => !document.querySelector('.native-user-image'));
    assert.equal(await page.locator('.tool-result-attachments').count(), 0);
    await page.evaluate(() => {
      while (window.toolImageFixture.snapshot().pending) window.toolImageFixture.release();
    });
    await page.evaluate(() => window.toolImageFixture.show('mcp-prompt'));
    const promptSummary = await open();
    assert.equal(await page.locator('.tool-result-attachments .native-user-image').count(), 2);
    assert.equal(await page.locator('.tool-activity-content .tool-result-attachments').count(), 1);
    await promptSummary.click();
    await settle();
    await page.waitForFunction(() => !document.querySelector('.native-user-image'));
    await page.evaluate(() => {
      while (window.toolImageFixture.snapshot().pending) window.toolImageFixture.release();
    });
    await page.evaluate(() => window.toolImageFixture.show('mcp-no-attachment'));
    await open();
    assert.equal(await page.locator('.native-user-image').count(), 0);
    assert.equal(await page.locator('.tool-result-attachments').count(), 0);
    assert.ok((await page.locator('.tool-mcp-result').innerText()).includes('synthetic text'));
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, artifact }));
    await browser.close();
    server.stop(true);
    process.exit(0);
  }
  assert.equal((await checkpoint('running')).images, 0);
  const picture = page.locator('.tool-image-activity svg[data-tool-glyph="view"]');
  const pictureMotion = () =>
    picture.evaluate((icon) =>
      icon
        .getAnimations({ subtree: true })
        .some((animation) => animation.effect?.getTiming().iterations === Infinity),
    );
  const drawing = await picture.innerHTML();
  assert.equal(await pictureMotion(), true);
  await page.evaluate(() => window.toolImageFixture.show());
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  const loading = await checkpoint('loading');
  assert.equal(await picture.innerHTML(), drawing);
  assert.equal(await pictureMotion(), false);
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
  assert.equal(await picture.innerHTML(), drawing);
  assert.equal(await pictureMotion(), false);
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
  const showGeneration = async (stage: string) => {
    await page.evaluate((stage) => window.toolImageFixture.show(stage), stage);
    await page.waitForFunction(
      (stage) => window.toolImageFixture.snapshot().stage === stage,
      stage,
    );
  };
  await showGeneration('generation-queued');
  const queued = await checkpoint('generation-queued');
  assert.equal(queued.cards, 1);
  assert.equal(queued.progress, '0');
  assert.equal(await page.locator('.tool-activity').count(), 0);
  const firstCard = await page.locator('.generated-image').elementHandle();
  await showGeneration('generation-approval');
  const approval = await checkpoint('generation-approval');
  assert.equal(approval.cards, 1);
  assert.equal(approval.progress, '0');
  assert.equal(await page.locator('.tool-activity').count(), 0);
  await showGeneration('generating');
  const progress = page.getByRole('progressbar', { name: '正在生成图片' });
  await progress.waitFor();
  const card = await page.locator('.generated-image').elementHandle();
  assert.ok(card);
  assert.equal(await firstCard!.evaluate((node) => node.isConnected), true);
  const requested = await checkpoint('generation-request');
  assert.equal(requested.images, 0);
  assert.equal(requested.cards, 1);
  assert.ok(Number(requested.progress) >= 1 && Number(requested.progress) < 100);
  assert.equal(requested.leases, 0);
  assert.equal(await page.locator('.conversation-trace-process .generated-image').count(), 0);
  assert.equal(
    await progress.evaluate((node) => getComputedStyle(node, '::before').animationPlayState),
    'running',
  );
  const summary = page.locator('button.agent-turn-summary');
  await summary.click();
  assert.equal(await summary.getAttribute('aria-expanded'), 'false');
  await page.waitForFunction(
    () =>
      Number(document.querySelector('.image-generation-progress')?.getAttribute('aria-valuenow')) >=
      15,
  );
  const inProgress = await checkpoint('generation-progress');
  const generationIcon = page.locator('.image-generation-badge svg[data-tool-glyph="generate"]');
  const generationMotion = () =>
    generationIcon.evaluate((svg) => svg.getAnimations({ subtree: true }).length);
  assert.ok(await generationMotion());
  assert.match(
    await generationIcon.evaluate((svg) => getComputedStyle(svg).color),
    /^rgb\((\d+), \1, \1\)$/u,
  );
  assert.ok(Number(inProgress.progress) > Number(requested.progress));
  assert.match(inProgress.badge!, /^约\d+%$/);
  await page
    .locator('.generated-image')
    .screenshot({ path: join(artifact, 'generation-card.png') });
  await showGeneration('generation-unconfirmed');
  const disconnected = await checkpoint('generation-unconfirmed');
  assert.equal(disconnected.badge, '等待确认');
  assert.equal(await generationMotion(), 0);
  assert.equal(disconnected.progress, null);
  assert.equal(
    await page
      .locator('.image-generation-progress')
      .evaluate((node) => getComputedStyle(node, '::before').animationPlayState),
    'paused',
  );
  await showGeneration('generating');
  await progress.waitFor();
  assert.ok(Number(await progress.getAttribute('aria-valuenow')) >= Number(inProgress.progress));
  assert.equal(await card.evaluate((node) => node.isConnected), true);
  await showGeneration('generation-finishing');
  const finishing = await checkpoint('generation-finishing');
  assert.equal(finishing.cards, 1);
  assert.ok(Number(finishing.progress) < 100);
  await showGeneration('generation-handoff');
  const handoff = await checkpoint('generation-handoff');
  assert.equal(handoff.cards, 1);
  assert.equal(handoff.progress, finishing.progress);
  await page.evaluate(() => window.toolImageFixture.show('generated'));
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  const generatedLoading = await checkpoint('generation-loading');
  assert.equal(generatedLoading.cards, 1);
  assert.equal(generatedLoading.progress, '100');
  assert.equal(generatedLoading.images, 0);
  assert.equal(generatedLoading.media[0]?.width, 268);
  assert.equal(generatedLoading.media[0]?.height, 268);
  const reveal = await card.evaluate(async (node) => {
    window.toolImageFixture.release();
    const frames = [];
    const start = performance.now();
    do {
      await new Promise(requestAnimationFrame);
      const box = node.getBoundingClientRect();
      const placeholder = node.querySelector('.image-generation-progress');
      const image = node.querySelector('.message-attachments')!;
      const style = getComputedStyle(image);
      frames.push({
        width: box.width,
        height: box.height,
        cards: document.querySelectorAll('.generated-image').length,
        pending: !!placeholder,
        dotsOpacity: placeholder ? Number(getComputedStyle(placeholder).opacity) : 0,
        imageOpacity: style.visibility === 'hidden' ? 0 : Number(style.opacity),
        loaded: node.querySelector('img')?.naturalWidth === 512,
      });
    } while (performance.now() - start < 700);
    return frames;
  });
  stages.push({ stage: 'generation-reveal', frames: reveal });
  assert.ok(reveal.every((frame) => frame.cards === 1 && (frame.pending || frame.loaded)));
  assert.ok(reveal.every((frame) => frame.width === 268));
  assert.ok(reveal.some((frame) => frame.height > 150 && frame.height < 268));
  assert.ok(reveal.every(({ imageOpacity, dotsOpacity }) => imageOpacity + dotsOpacity >= 0.99));
  assert.ok(
    reveal.some(
      ({ imageOpacity, dotsOpacity, loaded }) =>
        loaded && imageOpacity > 0 && imageOpacity < 1 && dotsOpacity > 0,
    ),
  );
  assert.equal(reveal.at(-1)?.imageOpacity, 1);
  assert.equal(reveal.at(-1)?.dotsOpacity, 0);
  const generated = await checkpoint('generation-ready');
  assert.equal(generated.images, 1);
  assert.equal(generated.badge, undefined);
  assert.equal(generated.cards, 1);
  assert.equal(generated.media[0]?.width, 268);
  assert.ok(Math.abs(generated.media[0]!.height - (268 * 400) / 720) < 1);
  assert.equal(await page.locator('.conversation-trace-process .generated-image').count(), 0);
  await page.locator('.generated-image button').click();
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  await page.evaluate(() => window.toolImageFixture.release());
  await page.locator('.image-gallery-image').waitFor();
  const previewWidth = await page
    .locator('.image-gallery-image')
    .evaluate((image) => image.getBoundingClientRect().width);
  assert.ok(previewWidth > generated.media[0]!.width);
  await page.getByRole('button', { name: '放大图片' }).click();
  await page.waitForFunction(
    (width) =>
      document.querySelector('.image-gallery-image')!.getBoundingClientRect().width > width,
    previewWidth,
  );
  await page.screenshot({ path: join(artifact, 'generation-zoomed.png') });
  await page.getByRole('button', { name: '重置图片缩放' }).click();
  await page.waitForFunction(
    (width) =>
      Math.abs(
        document.querySelector('.image-gallery-image')!.getBoundingClientRect().width - width,
      ) < 1,
    previewWidth,
  );
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: '下载图片' }).click();
  const saved = await download;
  assert.equal(saved.suggestedFilename(), 'image-abcdef123456.png');
  const path = await saved.path();
  assert.ok(path);
  assert.equal(
    await Bun.file(path).size,
    await page.evaluate(() => window.toolImageFixture.snapshot().bytes),
  );
  await page.screenshot({ path: join(artifact, 'generation-gallery.png') });
  await page.keyboard.press('Escape');
  await page.locator('.image-gallery-dialog').waitFor({ state: 'hidden' });
  await showGeneration('other-session');
  await showGeneration('generation-set-waiting');
  const set = page.locator('.generated-images');
  const pendingSet = await checkpoint('generation-set-waiting');
  assert.equal(pendingSet.cards, 4);
  assert.equal(await set.count(), 1);
  const thumbs = set
    .getByRole('group', { name: '生成图片缩略图' })
    .locator('.generated-image-thumbnails');
  const choices = thumbs.getByRole('button');
  const activeSlide = set.locator('.generated-image-slide:not([aria-hidden])');
  const gallery = page.locator('.image-gallery-dialog');
  const position = gallery.locator('.image-gallery-position');
  const currentOriginal = gallery.locator('.image-gallery-stage:not([aria-hidden]) img');
  const previousImage = gallery.getByRole('button', { name: '上一张图片' });
  const nextImage = gallery.getByRole('button', { name: '下一张图片' });
  const picker = gallery.getByRole('combobox', { name: '切换图片' });
  const releaseImage = async () => {
    await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
    await page.evaluate(() => window.toolImageFixture.release());
  };
  const originalReady = async (index: number, label: string) => {
    await releaseImage();
    const name = `image-abcdef12345${index}.png`;
    await gallery.locator('.image-gallery-viewport[aria-busy="false"]').waitFor();
    assert.equal(await currentOriginal.getAttribute('alt'), name);
    assert.equal((await position.textContent())!.trim(), label);
    assert.equal(await gallery.count(), 1);
    assert.equal(
      await currentOriginal.evaluate((img) => (img as HTMLImageElement).naturalWidth),
      512,
    );
  };
  const checkRail = async (count: number) => {
    assert.equal(await activeSlide.count(), 1);
    const active = await activeSlide.boundingBox();
    const boxes = await choices.evaluateAll((buttons) =>
      buttons.map((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
    assert.equal(boxes.length, count);
    assert.equal(new Set(boxes.map((box) => box.x)).size, 1);
    assert.ok(
      boxes.every(
        ({ x, width, height }) =>
          x >= active!.x + active!.width && width <= 60 && Math.abs(width - height) < 1,
      ),
    );
    assert.ok(boxes.every((box, i) => !i || box.y > boxes[i - 1]!.y));
    assert.equal(await thumbs.locator('[aria-pressed="true"]').count(), 1);
  };
  await checkRail(4);
  assert.equal(await set.getByRole('progressbar').count(), 1);
  assert.equal(await thumbs.getByRole('button', { name: /等待生成/ }).count(), 2);
  const second = await set.locator('.generated-image').nth(1).elementHandle();
  await showGeneration('generation-set-partial');
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  await page.evaluate(() => window.toolImageFixture.release());
  await page.waitForFunction(
    () =>
      document.querySelector('.generated-image-thumbnails img') &&
      !document.querySelector('.generated-image:has(img) .image-generation-progress'),
  );
  const partial = await checkpoint('generation-set-partial');
  assert.equal(partial.images, 1);
  assert.equal(partial.thumbnails, 1);
  assert.equal(await set.getByRole('progressbar').count(), 1);
  assert.equal(await thumbs.getByRole('button', { name: /图片生成失败/ }).count(), 1);
  assert.equal(
    await second!.evaluate((node) => node.querySelector('img')?.alt),
    'image-abcdef123451.png',
  );
  await choices.nth(2).click();
  assert.match((await activeSlide.textContent())!, /额度不足/);
  await checkpoint('generation-set-failed');
  await choices.nth(1).click();
  assert.equal(await activeSlide.locator('img').getAttribute('alt'), 'image-abcdef123451.png');
  const selected = await checkpoint('generation-set-selected');
  assert.deepEqual(selected.events, partial.events);
  await showGeneration('generation-set-ready');
  for (let i = 0; i < 2; i++) {
    await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
    await page.evaluate(() => window.toolImageFixture.release());
  }
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.generated-image-thumbnails img').length === 3 &&
      !document.querySelector('.image-generation-progress'),
  );
  const readySet = await checkpoint('generation-set-ready');
  assert.equal(readySet.cards, 3);
  assert.equal(readySet.thumbnails, 3);
  assert.equal(await choices.nth(1).getAttribute('aria-pressed'), 'true');
  assert.equal(await second!.evaluate((node) => node.isConnected), true);
  assert.deepEqual(
    await set
      .locator('.generated-image img')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('alt'))),
    ['image-abcdef123450.png', 'image-abcdef123451.png', 'image-abcdef123453.png'],
  );
  await choices.nth(1).press('End');
  assert.equal(await activeSlide.locator('img').getAttribute('alt'), 'image-abcdef123453.png');
  await choices.nth(3).press('Home');
  assert.equal(await activeSlide.locator('img').getAttribute('alt'), 'image-abcdef123450.png');
  assert.deepEqual(
    (await page.evaluate(() => window.toolImageFixture.snapshot())).events,
    readySet.events,
  );
  await activeSlide.locator('.image-gallery-trigger').click();
  await originalReady(0, '1 / 3');
  assert.equal(await previousImage.isDisabled(), true);
  await picker.selectOption({ index: 2 });
  await originalReady(3, '3 / 3');
  assert.equal(await nextImage.isDisabled(), true);
  await page.keyboard.press('Escape');
  await gallery.waitFor({ state: 'hidden' });
  assert.equal(await choices.nth(3).getAttribute('aria-pressed'), 'true');
  await showGeneration('other-session');
  await showGeneration('generation-set-three');
  for (let i = 0; i < 3; i++) {
    await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
    await page.evaluate(() => window.toolImageFixture.release());
  }
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.generated-image-thumbnails img').length === 3 &&
      [...document.images].every((img) => img.naturalWidth),
  );
  await checkRail(3);
  const verifiedThumbnails = await thumbs
    .locator('img')
    .evaluateAll((images) => images.map((item) => item.getAttribute('src')));
  assert.equal(new Set(verifiedThumbnails).size, 3);
  await choices.first().press('ArrowDown');
  assert.equal(await activeSlide.locator('img').getAttribute('alt'), 'image-abcdef123451.png');
  assert.equal(await activeSlide.locator('img').getAttribute('src'), verifiedThumbnails[1]);
  await checkpoint('generation-set-three');
  await set.screenshot({ path: join(artifact, 'generation-switcher.png') });
  await page.getByRole('button', { name: '预览图片：image-abcdef123451.png' }).click();
  await originalReady(1, '2 / 3');
  const dialog = await gallery.elementHandle();
  await page.screenshot({ path: join(artifact, 'generation-preview-switch.png') });
  await nextImage.click();
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  assert.equal(await currentOriginal.getAttribute('alt'), 'image-abcdef123451.png');
  assert.equal((await position.textContent())!.trim(), '2 / 3');
  assert.equal(await gallery.locator('.image-gallery-viewport').getAttribute('aria-busy'), 'true');
  await page.screenshot({ path: join(artifact, 'generation-preview-loading.png') });
  await originalReady(2, '3 / 3');
  await previousImage.click();
  await originalReady(1, '2 / 3');
  await page.keyboard.press('ArrowLeft');
  await page.evaluate(() => window.toolImageFixture.corrupt(true));
  await releaseImage();
  await gallery.getByRole('alert').waitFor();
  assert.equal(await currentOriginal.getAttribute('alt'), 'image-abcdef123451.png');
  assert.match((await gallery.getByRole('alert').textContent())!, /image-abcdef123450.png/);
  await page.screenshot({ path: join(artifact, 'generation-preview-error.png') });
  await page.evaluate(() => window.toolImageFixture.corrupt(false));
  await gallery.getByRole('button', { name: '重试' }).click();
  await originalReady(0, '1 / 3');
  await page.keyboard.press('ArrowRight');
  await originalReady(1, '2 / 3');
  await page.keyboard.press('ArrowRight');
  await originalReady(2, '3 / 3');
  assert.ok(await dialog!.evaluate((node) => node.isConnected));
  await page.keyboard.press('Escape');
  await gallery.waitFor({ state: 'hidden' });
  assert.equal(await choices.nth(2).getAttribute('aria-pressed'), 'true');
  assert.equal(await activeSlide.locator('img').getAttribute('src'), verifiedThumbnails[2]);
  assert.ok(
    await activeSlide
      .locator('.image-gallery-trigger')
      .evaluate((node) => node === document.activeElement),
  );
  await choices.nth(1).click();
  await page.setViewportSize({ width: 390, height: 690 });
  await checkpoint('generation-set-narrow');
  await checkRail(3);
  const shortBounds = await activeSlide.boundingBox();
  await showGeneration('generation-set-many');
  for (let i = 0; i < 3; i++) {
    await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
    await page.evaluate(() => window.toolImageFixture.release());
  }
  await page.waitForFunction(
    () => document.querySelectorAll('.generated-image-thumbnails img').length === 6,
  );
  await checkRail(6);
  assert.deepEqual(await activeSlide.boundingBox(), shortBounds);
  const railBounds = (await thumbs.boundingBox())!;
  const overflow = await thumbs.evaluate((node) => ({
    height: node.scrollHeight - node.clientHeight,
    width: node.scrollWidth - node.clientWidth,
    scrollbar: (node as HTMLElement).offsetWidth - node.clientWidth,
  }));
  assert.ok(overflow.height > 0, JSON.stringify(overflow));
  assert.equal(overflow.width, 0);
  assert.equal(overflow.scrollbar, 8);
  const beforeWheel = await page.evaluate(() => window.toolImageFixture.snapshot().events);
  await page.mouse.move(railBounds.x + 12, railBounds.y + 12);
  await page.mouse.wheel(0, 46);
  await page.waitForFunction(
    () => document.querySelector('.generated-image-thumbnails')!.scrollTop > 0,
  );
  assert.equal(await choices.nth(1).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await activeSlide.boundingBox(), shortBounds);
  await page.mouse.wheel(0, -600);
  await page.waitForFunction(
    () => document.querySelector('.generated-image-thumbnails')!.scrollTop === 0,
  );
  await choices.nth(1).press('End');
  assert.equal(await activeSlide.locator('img').getAttribute('alt'), 'image-abcdef123455.png');
  assert.ok(await thumbs.evaluate((rail) => rail.scrollTop > 0));
  assert.deepEqual(
    await page.evaluate(() => window.toolImageFixture.snapshot().events),
    beforeWheel,
  );
  await checkpoint('generation-set-many');
  await activeSlide.locator('.image-gallery-trigger').click();
  await originalReady(5, '6 / 6');
  await previousImage.click();
  await originalReady(4, '5 / 6');
  await page.screenshot({ path: join(artifact, 'generation-preview-narrow.png') });
  await page.keyboard.press('Escape');
  await gallery.waitFor({ state: 'hidden' });
  assert.equal(await choices.nth(4).getAttribute('aria-pressed'), 'true');
  await page.setViewportSize({ width: 1100, height: 760 });
  await choices.nth(4).press('Home');
  await checkRail(6);
  await set.screenshot({ path: join(artifact, 'generation-scroll.png') });
  const beforeDrag = await page.evaluate(() => window.toolImageFixture.snapshot().events);
  const wideRail = (await thumbs.boundingBox())!;
  const gutterX = wideRail.x + wideRail.width - 4;
  await page.mouse.move(gutterX, wideRail.y + 12);
  await page.mouse.down();
  await page.mouse.move(gutterX, wideRail.y + wideRail.height - 6, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction(() => {
    const rail = document.querySelector('.generated-image-thumbnails')!;
    return rail.scrollTop + rail.clientHeight >= rail.scrollHeight - 1;
  });
  assert.equal(await choices.first().getAttribute('aria-pressed'), 'true');
  assert.deepEqual(
    await page.evaluate(() => window.toolImageFixture.snapshot().events),
    beforeDrag,
  );
  await choices.last().click();
  await activeSlide.locator('.image-gallery-trigger').click();
  await originalReady(5, '6 / 6');
  await picker.selectOption({ index: 0 });
  await originalReady(0, '1 / 6');
  await gallery.getByRole('button', { name: '关闭图片预览' }).click();
  await gallery.waitFor({ state: 'hidden' });
  assert.equal(await choices.first().getAttribute('aria-pressed'), 'true');
  assert.equal(await thumbs.evaluate((rail) => rail.scrollTop), 0);
  await set.screenshot({ path: join(artifact, 'generation-preview-return.png') });
  await page.setViewportSize({ width: 390, height: 690 });
  await showGeneration('other-session');
  await showGeneration('generated');
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  await page.evaluate(() => window.toolImageFixture.release());
  await page.waitForFunction(() => document.images[0]?.naturalWidth === 512);
  const narrow = await checkpoint('generation-narrow');
  assert.ok(narrow.media[0]!.width <= 390);
  await page.evaluate(() => window.toolImageFixture.show('other-session'));
  assert.equal((await checkpoint('generation-switched')).images, 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await showGeneration('generating');
  await progress.waitFor();
  assert.equal(
    await progress.evaluate((node) => getComputedStyle(node, '::before').animationName),
    'none',
  );
  await page.locator('.kite-client').evaluate((node) => {
    node.classList.remove('dark');
    node.setAttribute('data-theme', 'light');
    (node as HTMLElement).style.background = 'white';
  });
  assert.equal((await checkpoint('generation-light')).cards, 1);
  await showGeneration('generation-stopping');
  assert.equal((await checkpoint('generation-stopping')).badge, '正在停止');
  await showGeneration('generation-cancelled');
  assert.equal((await checkpoint('generation-cancelled')).cards, 0);
  assert.ok(await page.getByText('已停止生成图片', { exact: true }).isVisible());
  await showGeneration('generating');
  await progress.waitFor();
  await showGeneration('generation-failed');
  assert.equal((await checkpoint('generation-failed')).cards, 0);
  const notice = page.locator('.image-generation-notice');
  assert.match((await notice.textContent())!, /额度不足/);
  const noticeLine = await notice.evaluate((node) => {
    const style = getComputedStyle(node);
    return { size: parseFloat(style.fontSize), height: parseFloat(style.lineHeight) };
  });
  assert.equal(noticeLine.height, Math.round(noticeLine.size * 1.55));
  assert.equal(
    await page.locator('.conversation-trace-process .image-generation-notice').count(),
    0,
  );
  await page.locator('button.tool-activity-summary').click();
  await page.getByText('image_generation_insufficient_quota', { exact: true }).waitFor();
  await checkpoint('generation-failure-detail');
  await page.locator('button.tool-activity-summary').click();
  await page
    .getByText('image_generation_insufficient_quota', { exact: true })
    .waitFor({ state: 'hidden' });
  await showGeneration('generating');
  await progress.waitFor();
  await showGeneration('generation-unknown');
  assert.equal((await checkpoint('generation-unknown')).cards, 0);
  assert.match((await notice.textContent())!, /超时.*可能已处理并计费.*避免重复提交/);
  assert.equal(await page.locator('.native-user-image').count(), 0);
  await showGeneration('generation-missing');
  await page
    .getByText('图片已生成，但无法读取预览。请在「资料空间」的「图片」中核对原图。')
    .waitFor();
  const missing = await checkpoint('generation-missing');
  assert.equal(missing.cards, 0);
  assert.equal(missing.leases, 0);
  await showGeneration('generating');
  await progress.waitFor();
  await page.evaluate(() => window.toolImageFixture.corrupt(true));
  await showGeneration('generated');
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  await page.evaluate(() => window.toolImageFixture.release());
  const retry = page.getByRole('button', { name: '重试读取图片：image-abcdef123456.png' });
  await retry.waitFor();
  const previewFailure = await checkpoint('generation-preview-failed');
  assert.equal(previewFailure.retry, 1);
  assert.equal(previewFailure.badge, undefined);
  await page.evaluate(() => window.toolImageFixture.corrupt(false));
  await retry.click();
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  await page.evaluate(() => window.toolImageFixture.release());
  await page.waitForFunction(() => document.images[0]?.naturalWidth === 512);
  assert.equal((await checkpoint('generation-preview-retry')).images, 1);
  await showGeneration('other-session');
  await showGeneration('generating');
  await progress.waitFor();
  await showGeneration('generated');
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  await page.evaluate(() => window.toolImageFixture.release());
  await page.waitForFunction(() => document.images[0]?.naturalWidth === 512);
  const reduced = await checkpoint('generation-reduced');
  assert.equal(reduced.images, 1);
  assert.equal(reduced.badge, undefined);
  assert.equal(await page.locator('.generated-image[data-revealing]').count(), 0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.reload();
  await page.waitForFunction(() => !!window.toolImageFixture);
  await page.evaluate(() => window.toolImageFixture.show('generated'));
  await page.waitForFunction(() => window.toolImageFixture.snapshot().pending === 1);
  await page.evaluate(() => window.toolImageFixture.release());
  await page.waitForFunction(() => document.images[0]?.naturalWidth === 512);
  const reopened = await checkpoint('generation-reopened');
  assert.equal(reopened.images, 1);
  assert.equal(reopened.badge, undefined);
  assert.equal(await page.locator('.generated-image[data-revealing]').count(), 0);
  writeFileSync(
    join(artifact, 'report.json'),
    JSON.stringify({ browser: browser.version(), stages, errors, passed: true }, null, 2),
  );
} finally {
  observe?.close();
  await browser.close();
  server.stop(true);
}
