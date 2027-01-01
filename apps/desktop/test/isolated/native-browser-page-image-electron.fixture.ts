import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, nativeImage } from 'electron';
import { captureBrowserPageImage } from '../../electron/browser-page-image';

assert.equal(app.commandLine.getSwitchValue('user-data-dir'), join(process.cwd(), 'user'));
const report: unknown[] = [];
const flush = () => writeFileSync(join(process.cwd(), 'report.json'), JSON.stringify(report));
setTimeout(() => {
  report.push('timeout');
  flush();
  app.exit(2);
}, 9000);
const html = `<!doctype html><meta charset="utf-8"><style>*{margin:0}main{height:1800px;background:rgb(232,236,242)}footer{height:120px;background:rgb(24,72,152)}</style><main>TOP</main><footer>END</footer>
<script>window.events=[];for(const name of ['scroll','resize','input','change','blur','focus','focusin','focusout','pagehide','pageshow'])addEventListener(name,()=>events.push(name),true)</script>`;
const sample = 'data:text/html;charset=UTF-8,' + encodeURIComponent(html);
const facts =
  '[innerWidth,innerHeight,devicePixelRatio,document.scrollingElement.clientWidth,document.scrollingElement.scrollHeight,scrollX,scrollY,document.activeElement.tagName,document.hasFocus(),performance.timeOrigin,document.querySelector("footer").getBoundingClientRect().top,events]';
async function run(zoom: number) {
  const w = new BrowserWindow({
    show: false,
    focusable: false,
    width: 880,
    height: 580,
    useContentSize: true,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
      partition: 'fixture-long',
    },
  });
  const c = w.webContents;
  c.session.webRequest.onBeforeRequest((details, respond) =>
    respond({ cancel: details.url !== sample }),
  );
  try {
    await c.loadURL(sample);
    c.setZoomFactor(zoom);
    c.debugger.attach('1.3');
    await new Promise((resolve) => setTimeout(resolve, 500));
    const before = await c.executeJavaScript(facts);
    report.push({ before });
    const result = await captureBrowserPageImage(
      c,
      nativeImage,
      { kind: 'full', format: 'png' },
      () => !w.isDestroyed() && c.getURL() === sample,
    );
    const png = nativeImage.createFromBuffer(Buffer.from(result.data, 'base64'));
    const { width, height } = png.getSize();
    const pixels = png.toBitmap();
    const pixel = (y: number) => [
      ...pixels.subarray((y * width + 200) * 4, (y * width + 200) * 4 + 4),
    ];
    report.push({ width, height, body: pixel(1799), footer: pixel(1800), bottom: pixel(1919) });
    assert.equal(width, before[3]);
    assert.equal(height, 1920);
    assert.deepEqual(pixel(1799), [242, 236, 232, 255]);
    assert.deepEqual(pixel(1800), [152, 72, 24, 255]);
    assert.deepEqual(pixel(1919), [152, 72, 24, 255]);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const after = await c.executeJavaScript(facts);
    assert.deepEqual(after, before);
    report.push({ after, unchanged: JSON.stringify(before) === JSON.stringify(after) });
  } finally {
    w.destroy();
  }
}
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(async () => {
    await run(1);
    await run(1.5);
  })
  .catch((e) => {
    report.push(String(e));
    process.exitCode = 1;
  })
  .finally(() => {
    flush();
    app.exit(process.exitCode === 1 ? 1 : 0);
  });
