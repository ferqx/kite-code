import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, WebContentsView } from 'electron';
import { createBrowserWebMcp, type WebMcpConfirmation } from '../../electron/browser-webmcp';

// Build this file alone and launch the bundle in a fresh scratch directory.
// Nothing on the command line can supply a site, a tool or its arguments.
assert.equal(app.commandLine.getSwitchValue('user-data-dir'), join(process.cwd(), 'user'));
const origin = 'https://diagnostics.invalid';
const url = `${origin}/sample`;
const html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<form toolname="sample_echo" tooldescription="Return a fixed sample" toolautosubmit><input name="city" toolparamdescription="City" required><button>Sample</button></form>
<script>document.modelContext?.registerTool({name:'sample_wait',description:'Wait for cancellation',
  inputSchema:{type:'object',properties:{}},execute:async()=>new Promise(()=>{})});
for(const form of document.forms)form.onsubmit=e=>{
 e.preventDefault();
 e.respondWith(form===document.forms[0]?Promise.resolve('sample-ok'):new Promise(()=>{}));
}</script>`;
const report: unknown[] = [process.versions.electron, process.versions.chrome];
function exit(code: number) {
  writeFileSync(join(process.cwd(), 'report.json'), JSON.stringify(report));
  app.exit(code);
}
setTimeout(() => exit(2), 15000);
async function run() {
  const views: WebContentsView[] = [];
  const viewsByProcess = new Set<number>();
  const signal = AbortSignal.timeout(12000);
  for (const enabled of [false, true, false]) {
    const view = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        partition: 'webmcp-fixture',
        ...(enabled ? { enableBlinkFeatures: 'WebMCP' } : {}),
      },
    });
    const page = view.webContents;
    if (!views.length) {
      page.session.webRequest.onBeforeRequest((request, next) =>
        next({ cancel: request.url !== url }),
      );
      page.session.protocol.handle('https', (request) =>
        request.url === url && request.method === 'GET'
          ? new Response(html, { headers: { 'content-type': 'text/html' } })
          : Response.error(),
      );
    }
    views.push(view);
    await page.loadURL(url);
    page.debugger.attach('1.3');
    viewsByProcess.add(page.getOSProcessId());
    const current = () => !page.isDestroyed() && page.getURL() === url;
    const confirmations: WebMcpConfirmation[] = [];
    let dispatched = 0;
    const mark = () => {
      dispatched++;
    };
    const factory = createBrowserWebMcp(
      page,
      async (request, stop) => {
        stop.throwIfAborted();
        assert.ok(enabled && current());
        const name = confirmations.length >= 2 ? 'sample_wait' : 'sample_echo';
        assert.deepEqual(request, {
          origin,
          url,
          name,
          input: name === 'sample_echo' ? { city: 'Paris' } : {},
        });
        confirmations.push(request);
        // The first exact request is denied. Only the three explicit, fixed
        // fixture requests below may receive a one-time test approval.
        return confirmations.length >= 2 && confirmations.length <= 4;
      },
      enabled,
    );
    try {
      const list = await factory.list(current, signal);
      report.push({ enabled, list });
      assert.equal(list.invocable, enabled);
      const echo = { name: 'sample_echo', input: { city: 'Paris' } };
      await assert.rejects(factory.invoke(echo, current, signal, mark));
      assert.equal(dispatched, 0);
      if (!enabled) {
        assert.equal(confirmations.length, 0);
        continue;
      }
      assert.equal(confirmations.length, 1);
      await factory.list(current, signal);
      const first = await factory.invoke(echo, current, signal, mark);
      const result = await factory.result({ handle: first.handle }, current, signal);
      report.push({ status: result.status, output: result.output });
      assert.equal(result.output, 'sample-ok');
      await factory.list(current, signal);
      const second = await factory.invoke(
        { name: 'sample_wait', input: {} },
        current,
        signal,
        mark,
      );
      const cancelled = await factory.cancel({ handle: second.handle }, current, signal);
      report.push({ status: cancelled.status, dispatched, confirmations: confirmations.length });
      assert.equal(cancelled.status, 'cancelled');
      assert.equal(dispatched, 2);
      await factory.list(current, signal);
      let cancellations = 0;
      const observe = (_event: Electron.Event, method: string, data: { status?: string }) => {
        if (method === 'WebMCP.toolResponded' && data.status === 'Canceled') cancellations++;
      };
      page.debugger.on('message', observe);
      try {
        const pending = await factory.invoke(
          { name: 'sample_wait', input: {} },
          current,
          signal,
          mark,
        );
        assert.equal(pending.status, 'pending');
        await Promise.all([factory.dispose(), factory.dispose()]);
        assert.equal(cancellations, 1);
        assert.equal(dispatched, 3);
        await assert.rejects(factory.invoke(echo, current, signal, mark));
        assert.equal(dispatched, 3);
        report.push({
          forcedCleanup: true,
          cancellations,
          dispatched,
          confirmations: confirmations.length,
        });
      } finally {
        page.debugger.off('message', observe);
      }
    } finally {
      await factory.dispose();
    }
  }
  assert.equal(viewsByProcess.size, 3);
  for (const [i, v] of views.entries()) {
    const discovery = createBrowserWebMcp(v.webContents, async () => false);
    try {
      const result = await discovery.list(() => v.webContents.getURL() === url, signal);
      assert.equal(result.invocable, false);
      assert.equal(result.declaredCount, i === 1 ? 2 : 0);
    } finally {
      await discovery.dispose();
      v.webContents.close();
    }
  }
}
app
  .whenReady()
  .then(run)
  .then(
    () => exit(0),
    (e) => {
      report.push(String(e));
      exit(1);
    },
  );
