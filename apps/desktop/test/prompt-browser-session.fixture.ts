import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { chromium, type Locator } from 'playwright';
import { build } from 'vite';
import { countHistoryRenders } from './history-isolation-browser.fixture';
import type {} from './prompt-send-browser.fixture';

const directory = import.meta.dir;
export const historyIsolation = process.argv.includes('--history-isolation');
export const attachmentSending = process.argv.includes('--attachment-sending-only');
const cache = path.resolve(directory, '../../../.cache');
mkdirSync(cache, { recursive: true });
export const artifact = mkdtempSync(path.join(cache, 'prompt-send-browser-'));
const existing = process.argv
  .find((value) => value.startsWith('--built='))
  ?.slice('--built='.length);
const output = existing ? path.resolve(existing) : path.join(artifact, 'dist');
if (!existing)
  await build({
    root: path.dirname(directory),
    configFile: false,
    worker: { format: 'es' },
    envFile: false,
    plugins: [...(historyIsolation ? [countHistoryRenders()] : []), react(), tailwindcss()],
    base: './',
    logLevel: 'error',
    define: { __KITE_DESKTOP_TEST_DIAGNOSTICS__: 'false', 'process.env.NODE_ENV': '"production"' },
    build: {
      outDir: output,
      emptyOutDir: false,
      lib: {
        entry: path.join(directory, 'prompt-send-browser.fixture.tsx'),
        formats: ['es'],
        fileName: 'fixture',
        cssFileName: 'fixture',
      },
      target: 'esnext',
    },
  });
export const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname === '/favicon.ico') return new Response(null, { status: 204 });
    if (pathname === '/')
      return new Response(
        '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        { headers: { 'content-type': 'text/html' } },
      );
    const file = path.resolve(output, `.${pathname}`);
    return file.startsWith(output + path.sep)
      ? new Response(Bun.file(file))
      : new Response(null, { status: 404 });
  },
});
console.log(JSON.stringify({ url: server.url.toString(), artifact }));
if (process.argv.includes('--serve')) await new Promise(() => {});
export const browser = await chromium.launch({
  headless: !process.argv.includes('--observe'),
  ...(process.argv.includes('--bundled-chromium') ? {} : { channel: 'chrome' }),
  chromiumSandbox: true,
});
if (process.argv.includes('--observe')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await page.goto(server.url.toString());
  await page.evaluate(() => {
    document.title = '提示词 Markdown 发送核验';
  });
  console.log(JSON.stringify({ observing: true }));
  await new Promise<void>((resolve) => process.once('SIGINT', resolve));
  await browser.close();
  server.stop(true);
  process.exit(0);
}
export const cases: unknown[] = [];

export async function verifyPrimaryButtonPress(button: Locator) {
  const { mouse, keyboard } = button.page();
  const paint = () =>
    button.evaluate(async (node) => {
      await Promise.all(node.getAnimations().map((animation) => animation.finished));
      const style = getComputedStyle(node);
      return {
        active: node.matches(':active'),
        hover: node.matches(':hover'),
        background: style.backgroundColor,
        color: style.color,
      };
    });
  await mouse.move(0, 0);
  const rest = await paint();
  await button.hover();
  const hover = await paint();
  await mouse.down();
  try {
    await mouse.move(0, 0);
    assert.deepEqual(await paint(), { ...rest, active: true, hover: false });
    await button.hover();
    assert.deepEqual(await paint(), { ...hover, active: true, hover: true });
  } finally {
    await mouse.move(0, 0);
    await mouse.up();
  }
  assert.deepEqual(await paint(), rest);

  await button.focus();
  await keyboard.down('Space');
  try {
    assert.deepEqual(await paint(), { ...hover, active: true, hover: false });
  } finally {
    // Cancel the keyboard press without invoking the action.
    await button.blur();
    await keyboard.up('Space');
  }
}
