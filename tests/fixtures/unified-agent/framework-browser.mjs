import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const [url, file, kind] = process.argv.slice(2);
const { chromium } = createRequire(resolve('apps/desktop/package.json'))('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  const errors = [];
  let update = false,
    chunk = false;
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.ok() && new URL(response.url()).pathname.endsWith('.hot-update.js')) chunk = true;
    if (response.status() >= 500)
      errors.push(response.status() + ' ' + new URL(response.url()).pathname);
  });
  page.on('websocket', (socket) =>
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.startsWith('{')) return;
      const event = JSON.parse(payload);
      if (kind === 'vite' ? event.type === 'update' : event.action === 'built') update = true;
    }),
  );
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === new URL(url).origin
      ? route.continue()
      : route.abort(),
  );
  const start = Date.now();
  await page.goto(url, { timeout: 90000 });
  await page.getByRole('button').click();
  await page.getByText('origin 1', { exact: true }).waitFor();
  await page.evaluate(() => {
    window.guard = 'alive';
  });
  const changed = Date.now();
  const source = readFileSync(file, 'utf8');
  assert(source.includes('origin'));
  try {
    writeFileSync(file, source.replace('origin', 'updated'));
    await page.getByText('updated 1', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.guard), 'alive');
    assert(update);
    if (kind !== 'vite') assert(chunk);
    console.info(
      'Chrome state retained',
      kind,
      'load and click ms',
      changed - start,
      'update ms',
      Date.now() - changed,
    );
  } finally {
    writeFileSync(file, source);
    assert.deepEqual(errors, []);
  }
} finally {
  await browser.close();
}
