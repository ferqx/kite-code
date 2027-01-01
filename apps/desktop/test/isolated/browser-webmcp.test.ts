import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { chromium } from 'playwright';
import { inspectBrowserWebMcp } from '../../electron/browser-webmcp';

const url = 'https://discovery.invalid/';
function fixture() {
  const events = new EventEmitter();
  const calls: string[] = [];
  const frame = { id: 'top', loaderId: 'original', url, securityOrigin: new URL(url).origin };
  const state = { owned: true, enable: async () => {}, disable: async () => {} };
  const debug = Object.assign(events, {
    isAttached: () => true,
    async sendCommand(method: string) {
      calls.push(method);
      switch (method) {
        case 'Page.getFrameTree':
          return { frameTree: { frame: { ...frame } } };
        case 'WebMCP.enable':
          return state.enable();
        case 'WebMCP.disable':
          return state.disable();
        default:
          throw Error('unexpected protocol operation');
      }
    },
  });
  const run = (signal = new AbortController().signal) =>
    inspectBrowserWebMcp(
      { debugger: debug as unknown as Electron.Debugger, getURL: () => url },
      () => state.owned,
      signal,
    );
  return { state, frame, events, calls, run };
}

test('WebMCP projects bounded declaration hints from the original top frame only', async () => {
  const f = fixture();
  f.state.enable = async () => {
    f.events.emit('message', {}, 'WebMCP.toolsAdded', {
      tools: [
        {
          frameId: 'top',
          name: 'lookup_catalog',
          description: 'private',
          annotations: { readOnly: true },
          inputSchema: { secret: 'value' },
        },
        { frameId: 'top', name: 'checkInventory', annotations: { readOnly: 'yes' } },
        { frameId: 'top', name: 'getApiToken' },
        { frameId: 'top', name: '<b>script</b>' },
        { frameId: 'top', name: 'withdrawn' },
        { frameId: 'foreign', name: 'ignored' },
      ],
    });
    f.events.emit('message', {}, 'WebMCP.toolsRemoved', {
      tools: [{ frameId: 'top', name: 'withdrawn' }],
    });
    f.events.emit(
      'message',
      {},
      'WebMCP.toolsAdded',
      { tools: [{ frameId: 'top', name: 'other' }] },
      'other-session',
    );
    f.events.emit('message', {}, 'WebMCP.toolResponded', { output: 'secret' });
  };
  expect(await f.run()).toEqual({
    available: true,
    declaredCount: 4,
    readOnlyHints: 1,
    invocable: false,
    truncated: true,
    tools: [
      { name: 'lookup_catalog', readOnlyHint: true, invocable: false },
      { name: 'checkInventory', readOnlyHint: false, invocable: false },
    ],
  });
  expect(f.calls).toEqual([
    'Page.getFrameTree',
    'WebMCP.enable',
    'Page.getFrameTree',
    'WebMCP.disable',
  ]);
  expect(f.events.eventNames()).toEqual([]);
});

test('unsupported discovery, stale loader, cancellation and teardown failures never expose a declaration', async () => {
  const unsupported = fixture();
  unsupported.state.enable = async () => {
    throw Error("Protocol error: 'WebMCP.enable' wasn't found");
  };
  expect(await unsupported.run()).toMatchObject({ available: false, invocable: false, tools: [] });
  for (const mode of ['loader', 'origin', 'revoke', 'duplicate', 'detach', 'disable']) {
    const f = fixture();
    f.state.enable = async () => {
      const item = { frameId: 'top', name: 'lookup_catalog' };
      f.events.emit('message', {}, 'WebMCP.toolsAdded', {
        tools: mode === 'duplicate' ? [item, item] : [item],
      });
      if (mode === 'loader') f.frame.loaderId = 'other';
      if (mode === 'origin') f.frame.securityOrigin = 'null';
      if (mode === 'revoke') f.state.owned = false;
      if (mode === 'detach') f.events.emit('detach');
    };
    if (mode === 'disable')
      f.state.disable = async () => {
        throw Error('failed');
      };
    await expect(f.run()).rejects.toThrow();
    expect(f.events.eventNames()).toEqual([]);
  }
  const f = fixture();
  const entered = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  f.state.enable = async () => {
    entered.resolve();
    await pending.promise;
  };
  const cancel = new AbortController();
  const first = f.run(cancel.signal);
  await entered.promise;
  await expect(f.run()).rejects.toThrow('busy');
  cancel.abort();
  await expect(first).rejects.toThrow();
  pending.resolve();
  expect(f.events.eventNames()).toEqual([]);
  expect(f.calls.at(-1)).toBe('WebMCP.disable');
});

test('isolated experimental Chrome discovers a native declarative form without invoking it', async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-experimental-web-platform-features'],
    headless: true,
    chromiumSandbox: true,
    timeout: 12000,
  });
  try {
    const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
    const page = await context.newPage();
    let requests = 0;
    await context.route('**/*', async (route) => {
      requests++;
      if (route.request().url() !== url) return route.abort();
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="icon" href="data:,"><form toolname="lookup_catalog" tooldescription="Private page instructions"><input name="item" toolparamdescription="Item"><button>Find</button></form>',
      });
    });
    await page.goto(url);
    const session = await context.newCDPSession(page);
    const events = new EventEmitter();
    for (const method of ['WebMCP.toolsAdded', 'WebMCP.toolsRemoved'] as const)
      session.on(method, (params) => events.emit('message', {}, method, params));
    const debug = Object.assign(events, {
      isAttached: () => true,
      sendCommand(method: string) {
        expect(['Page.getFrameTree', 'WebMCP.enable', 'WebMCP.disable']).toContain(method);
        return session.send(method as never);
      },
    });
    const result = await inspectBrowserWebMcp(
      { debugger: debug as unknown as Electron.Debugger, getURL: () => page.url() },
      () => true,
      AbortSignal.timeout(10000),
    );
    expect(result).toEqual({
      available: true,
      declaredCount: 1,
      readOnlyHints: 0,
      invocable: false,
      truncated: false,
      tools: [{ name: 'lookup_catalog', readOnlyHint: false, invocable: false }],
    });
    expect(requests).toBe(1);
    expect(events.eventNames()).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);

test('a bounded list marks omitted names and a stalled native discovery expires without a retry', async () => {
  const f = fixture();
  f.state.enable = async () => {
    f.events.emit('message', {}, 'WebMCP.toolsAdded', {
      tools: Array.from({ length: 20 }, (_, i) => ({
        frameId: 'top',
        name: `lookup_${String.fromCharCode(97 + i)}`,
      })),
    });
  };
  const report = await f.run();
  expect(report.tools).toHaveLength(16);
  expect(report.declaredCount).toBe(20);
  expect(report.truncated).toBe(true);
  const gate = Promise.withResolvers<void>();
  f.state.enable = () => gate.promise;
  const start = performance.now();
  await expect(f.run()).rejects.toThrow();
  expect(performance.now() - start).toBeGreaterThanOrEqual(4900);
  expect(f.calls.filter((method) => method === 'WebMCP.enable')).toHaveLength(2);
  expect(f.calls.at(-1)).toBe('WebMCP.disable');
  expect(f.events.eventNames()).toEqual([]);
  gate.resolve();
}, 9000);
