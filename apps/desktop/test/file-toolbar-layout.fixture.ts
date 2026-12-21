/** Headless production CSS geometry. No user app or data; only synthetic preview bridge. */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';
import { imageDisplayDocument } from '../electron/image-display-document';

const transparent = (value: string) => value === 'rgba(0, 0, 0, 0)' || value === 'transparent';
const root = await mkdtemp(join(tmpdir(), 'kite-file-toolbar-layout-'));
await build({
  root: dirname(import.meta.dir),
  configFile: false,
  envFile: false,
  logLevel: 'error',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [react(), tailwindcss()],
  build: {
    outDir: root,
    emptyOutDir: false,
    lib: {
      entry: resolve(import.meta.dir, 'file-toolbar-layout-renderer.fixture.tsx'),
      formats: ['es'],
      fileName: () => 'renderer.js',
      cssFileName: 'renderer',
    },
  },
});
const assets = new Set(await readdir(root));
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/')
      return new Response(
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/renderer.css"><div id="root"></div><script type="module" src="/renderer.js"></script>',
        { headers: { 'content-type': 'text/html' } },
      );
    if (assets.has(path.slice(1))) return new Response(Bun.file(join(root, path.slice(1))));
    return new Response(null, { status: 404 });
  },
});
const browser = await chromium.launch({ headless: true, chromiumSandbox: true, channel: 'chrome' });
try {
  for (const origin of ['local', 'output'])
    for (const width of [320, 820])
      for (const mediaType of [
        'image/png',
        'image/tiff',
        'image/svg+xml',
        'video/mp4',
        'text/plain',
      ]) {
        const page = await browser.newPage({ viewport: { width, height: 400 }, locale: 'zh-CN' });
        const errors: string[] = [];
        page.on('pageerror', (error) => {
          errors.push(error.message);
          console.error(error.message);
        });
        await page.goto(
          new URL(`/?${new URLSearchParams({ origin, mediaType })}`, server.url).href,
        );
        await page.locator('.native-preview-open-trigger').waitFor({ timeout: 7000 });
        if (['image/png', 'image/svg+xml'].includes(mediaType))
          await page.locator('[aria-label=图片缩放]').waitFor({ timeout: 7000 });
        await page.waitForFunction(() => !document.querySelector('.native-file-preview-state'));
        const geometry = await page.evaluate(() => {
          const bars = [...document.querySelectorAll('.native-preview-toolbar')];
          const controls = [...bars[0]!.querySelectorAll('button')].map((el) => {
            const r = el.getBoundingClientRect();
            return {
              label: el.getAttribute('aria-label'),
              left: r.left,
              right: r.right,
              centerY: (r.top + r.bottom) / 2,
            };
          });
          return { bars: bars.length, controls, scrollWidth: document.documentElement.scrollWidth };
        });
        assert.equal(geometry.bars, 1);
        assert.equal(
          geometry.controls.some((control) => control.label === '图片缩放'),
          ['image/png', 'image/svg+xml'].includes(mediaType),
        );
        assert.ok(
          geometry.controls.every((control) => control.left >= 0 && control.right <= width),
        );
        assert.ok(
          geometry.controls.every(
            (control) => Math.abs(control.centerY - geometry.controls[0]!.centerY) < 1,
          ),
        );
        assert.equal(errors.length, 0);
        console.log(JSON.stringify({ origin, width, mediaType, ...geometry }));
        if (width === 320 && mediaType === 'image/png') {
          await page.emulateMedia({ reducedMotion: 'reduce' });
          const controls = page.locator('.native-preview-toolbar button');
          for (let index = 0; index < (await controls.count()); index++) {
            const control = controls.nth(index);
            const style = () =>
              control.evaluate((el) => {
                const own = getComputedStyle(el);
                const wrappers = [];
                for (
                  let parent = el.parentElement;
                  parent && !parent.classList.contains('native-file-preview');
                  parent = parent.parentElement
                )
                  wrappers.push(getComputedStyle(parent).backgroundColor);
                return {
                  own: own.backgroundColor,
                  outline: own.outlineStyle,
                  shadow: own.boxShadow,
                  wrappers,
                  nested: [...el.querySelectorAll('*')].map(
                    (child) => getComputedStyle(child).backgroundColor,
                  ),
                };
              });
            await page.mouse.move(0, 100);
            const idle = await style();
            await control.hover();
            const hovered = await style();
            if (index === 0 && process.env.KITE_TOOLBAR_SCREENSHOTS)
              await page.locator('.native-preview-toolbar').screenshot({
                path: join(process.env.KITE_TOOLBAR_SCREENSHOTS, `${origin}-hover.png`),
              });
            assert.ok(idle.wrappers.every(transparent) && hovered.wrappers.every(transparent));
            assert.ok(hovered.nested.every(transparent), JSON.stringify(hovered));
            assert.notEqual(hovered.own, idle.own);
            await page.mouse.move(0, 100);
            await control.focus();
            const focus = await style();
            assert.ok(focus.outline !== 'none' || focus.shadow !== 'none');
            console.log(
              JSON.stringify({
                origin,
                hoverLabel: await control.getAttribute('aria-label'),
                idle,
                hovered,
                focus,
              }),
            );
          }
          if (process.env.KITE_TOOLBAR_SCREENSHOTS)
            await page.locator('.native-preview-toolbar').screenshot({
              path: join(process.env.KITE_TOOLBAR_SCREENSHOTS, `${origin}-focus.png`),
            });
        }
        await page.close();
      }
  for (const colorScheme of ['light', 'dark'] as const) {
    const page = await browser.newPage({ viewport: { width: 320, height: 240 }, colorScheme });
    await page.setContent(
      imageDisplayDocument({
        width: 200,
        height: 100,
        sourceWidth: 200,
        sourceHeight: 100,
        animated: false,
      }),
    );
    const outer = page.locator('.image-controls'),
      inner = page.locator('.image-zoom-control');
    const style = () =>
      outer.evaluate((el) => {
        const outerStyle = getComputedStyle(el),
          innerStyle = getComputedStyle(el.querySelector('.image-zoom-control')!);
        return {
          outer: outerStyle.backgroundColor,
          inner: innerStyle.backgroundColor,
          outline: outerStyle.outlineStyle,
        };
      });
    const idle = await style();
    await inner.hover();
    const hovered = await style();
    assert.notEqual(hovered.outer, idle.outer);
    assert.ok(transparent(idle.inner) && transparent(hovered.inner));
    if (process.env.KITE_TOOLBAR_SCREENSHOTS)
      await outer.screenshot({
        path: join(process.env.KITE_TOOLBAR_SCREENSHOTS, `${colorScheme}-legacy-hover.png`),
      });
    await page.mouse.move(0, 100);
    await page.locator('#image-zoom').focus();
    const focus = await style();
    assert.ok(transparent(focus.inner));
    assert.notEqual(focus.outline, 'none');
    console.log(JSON.stringify({ colorScheme, legacy: true, idle, hovered, focus }));
    await page.close();
  }
} finally {
  await browser.close();
  server.stop();
  await rm(root, { recursive: true, force: true });
}
