// Launch only the compiled test in a fresh data directory, without a focus-emulating driver.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BaseWindow, BrowserWindow, WebContentsView } from 'electron';
import type { BrowserTab } from '../../electron/browser/shared';
import { createTaskSurface } from '../../electron/browser/task-surface';
import type { NativeRootWindow } from '../../electron/native-root-window';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const facts: unknown[] = [];
assert.equal(app.commandLine.getSwitchValue('user-data-dir'), join(process.cwd(), 'user'));
function finish(status: number) {
  writeFileSync(join(process.cwd(), 'report.json'), JSON.stringify(facts));
  app.exit(status);
}
setTimeout(() => finish(2), 24000);
async function testSurface() {
  const root = new BaseWindow({ show: false, width: 800, height: 600 }) as NativeRootWindow;
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'surface-test',
      devTools: false,
    },
  });
  const sibling = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'surface-test',
    },
  });
  root.contentView.addChildView(view);
  root.contentView.addChildView(sibling);
  view.setVisible(false);
  sibling.setVisible(false);
  view.setBounds({ x: 0, y: 0, width: 800, height: 540 });
  const contents = view.webContents,
    debug = contents.debugger;
  const html =
    '<!doctype html><title>Surface</title><main>Original</main><script>window.ticks=0;window.events=[];setInterval(()=>ticks++,25); for(const event of ["freeze","resume"])document.addEventListener(event,()=>events.push([event,Math.round(performance.now()),ticks]));</script>';
  contents.session.webRequest.onBeforeRequest((request, cb) =>
    cb({ cancel: !request.url.startsWith('data:') }),
  );
  await contents.loadURL('data:text/html,' + encodeURIComponent(html));
  debug.attach('1.3');
  await debug.sendCommand('Page.enable');
  const read = () =>
    contents.executeJavaScript(
      '({ticks,events,hidden:document.hidden,origin:performance.timeOrigin})',
    );
  const initial = await read();
  const frame = contents.mainFrame;
  let disposed = false,
    broken = false,
    marks = 0;
  const surface = createTaskSurface(
    { view, sizeEpoch: 0 } as BrowserTab,
    root,
    () => !disposed,
    () => {},
    () => {
      broken = true;
    },
    () => 1,
  );
  const valid = () => !disposed && !broken && contents.mainFrame === frame;
  const mark = () => {
    marks++;
  };
  const normal = async () => {
    await surface.settle();
    assert.equal(surface.owns(), false);
    assert.equal(BrowserWindow.fromWebContents(contents), root);
    assert.equal(contents.getBackgroundThrottling(), true);
    assert.equal(sibling.webContents.getBackgroundThrottling(), true);
    assert.equal(valid(), true);
  };
  // The hidden root cannot own a visible window. Prevent showing any test UI.
  // Live and frozen scheduling only run while the test root is available.
  root.setOpacity(0);
  root.setFocusable(false);
  root.setIgnoreMouseEvents(true);
  root.showInactive();
  const origin = 'https://diagnostics.invalid';
  await surface.keep('live', 5000, origin, valid, mark);
  assert(surface.owns());
  assert.equal(contents.getBackgroundThrottling(), false);
  assert.equal(sibling.webContents.getBackgroundThrottling(), true);
  await delay(550);
  const live = await read();
  assert(live.ticks - initial.ticks >= 5);
  await surface.keep('throttled', 30000, origin, valid, mark);
  await normal();
  await surface.keep('frozen', 5000, origin, valid, mark);
  await delay(1300);
  assert(surface.owns());
  await surface.keep('throttled', 30000, origin, valid, mark);
  await normal();
  const first = await read();
  assert.deepEqual(
    first.events.map((v: unknown[]) => v[0]),
    ['freeze', 'resume'],
  );
  assert(first.events[1][1] - first.events[0][1] >= 1100);
  assert.equal(first.events[0][2], first.events[1][2]);
  await surface.keep('frozen', 650, origin, valid, mark);
  await delay(1000);
  await normal();
  const last = await read();
  assert.deepEqual(
    last.events.map((v: unknown[]) => v[0]),
    ['freeze', 'resume', 'freeze', 'resume'],
  );
  assert.equal(last.events[2][2], last.events[3][2]);
  assert.equal(last.origin, initial.origin);
  assert.equal(marks, 5);
  facts.push({ initial, live, last, marks });
  await debug.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  await assert.rejects(surface.keep('frozen', 1000, origin, valid, mark), /background_required/);
  assert.equal(marks, 5);
  await normal();
  await debug.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false });
  disposed = true;
  debug.detach();
  contents.close();
  sibling.webContents.close();
  root.destroy();
}
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(testSurface)
  .then(
    () => finish(0),
    (error) => {
      facts.push(String(error), error.stack?.split('\n')[1]);
      finish(1);
    },
  );
