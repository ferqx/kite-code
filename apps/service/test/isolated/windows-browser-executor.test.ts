import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Json } from '@kite-ai/agent/extensions';
import { createBrowserConfiguration } from '../../src/browser-configuration';
import { createPageDriver } from '../../src/browser-script/page-driver';
import { createDesktopBrowserTransport } from '../../src/desktop-browser';
import { buildTraceEngineAssets } from '../../src/trace-extensions/engine/build-assets';
import * as traceRuntime from '../../src/trace-runtime';
import { windowsComputerExecutor } from '../../src/windows-computer-executor';

let root: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'kite-browser-guest-'));
  await buildTraceEngineAssets(root);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const signal = new AbortController().signal;
test('Windows browser scripts preserve private cells and expose only the validated page facade', async () => {
  const executor = await windowsComputerExecutor(root)!.browser('session');
  try {
    const calls: string[] = [];
    const call = async (method: string): Promise<Json> => {
      calls.push(method);
      if (method === 'open') return 'page';
      if (method === 'frame')
        return {
          token: 'scoped',
          url: 'https://example.org/terms',
          title: 'Terms',
          snapshot: '- statictext "Fare 028"',
        };
      if (method === 'snapshot') return { snapshot: '- statictext "Receipt 024"', elements: [] };
      return null;
    };
    const run = (code: string) => executor.execute({ signal, code, call });
    expect(
      await run(
        'const tab=await browser.open("https://example.org"); const view=await tab.snapshot(); view.text',
      ),
    ).toEqual({ value: 'Receipt 024', output: '' });
    expect(
      await run(
        'console.log(typeof require, typeof process, typeof fetch, typeof computer); await tab.getByRole("button",{name:"Submit"}).click(); tab.id',
      ),
    ).toEqual({ value: 'page', output: 'undefined undefined undefined undefined\n' });
    expect((await run('const tab=1; return tab')).value).toBe(1);
    expect((await run('tab.id')).value).toBe('page');
    expect(calls).toEqual(['open', 'snapshot', 'click']);
    expect(
      await run(
        'const child=await tab.frame({name:"terms"});const terms=await child.snapshot();[terms.text,child.main().id,"token" in terms]',
      ),
    ).toEqual({ value: ['Fare 028', 'page', false], output: '' });
    expect(calls.slice(-2)).toEqual(['frame', 'frame']);
  } finally {
    expect(await executor.close()).toEqual({ confirmed: true });
  }
});
test('Windows browser stops concurrent actions on a recoverable failure and retires an interrupted guest', async () => {
  const executor = await windowsComputerExecutor(root)!.browser('session');
  const calls: string[] = [];
  const call = async (method: string) => {
    calls.push(method);
    throw Error('stale');
  };
  try {
    const reply = await executor.execute({
      code: 'await Promise.all([browser.tabs.list(),browser.open("https://example.org")])',
      signal,
      call,
      recoverableFailure: () => ({ message: 'browser_tab_stale' }),
    });
    expect(reply.failure).toEqual({ kind: 'api', message: 'browser_tab_stale' });
    expect(calls).toEqual(['tabs']);
    expect((await executor.execute({ code: '2+3', signal, call })).value).toBe(5);
    await expect(executor.execute({ code: 'while(true){}', signal, call })).rejects.toThrow();
    await expect(executor.execute({ code: '1', signal, call })).rejects.toThrow();
  } finally {
    expect(await executor.close()).toEqual({ confirmed: true });
  }
});

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'Windows registers the desktop browser only with verified assets and a paired endpoint',
  () => {
    const paths = spyOn(traceRuntime, 'selectTraceRuntimeAssetPaths').mockReturnValue({
      engine: root,
      opentelemetry: root,
    });
    try {
      const options = {
        privateDirectory: root,
        desktopBrowser: { endpoint: 'http://127.0.0.1:9/kite-page', token: 'a'.repeat(72) },
      };
      const configuration = createBrowserConfiguration(options);
      expect(configuration.executionAvailable).toBe(true);
      expect(
        configuration.capabilities.some(
          (o) => o.definitionId === 'browser.execute' && o.hardAllowed,
        ),
      ).toBe(true);
      expect(createBrowserConfiguration({ privateDirectory: root }).executionAvailable).toBe(false);
      expect(
        createBrowserConfiguration({ ...options, configuration: false }).executionAvailable,
      ).toBe(false);
      paths.mockReturnValue({ engine: join(root, 'missing'), opentelemetry: root });
      expect(createBrowserConfiguration(options).executionAvailable).toBe(false);
    } finally {
      paths.mockRestore();
    }
  },
);

test('closing a Windows browser guest during a page request discards the reply and pending work', async () => {
  const executor = await windowsComputerExecutor(root)!.browser('session');
  const calls: string[] = [];
  const pending = executor.execute({
    signal,
    code: 'await browser.tabs.list(); await browser.open("https://example.org")',
    async call(method) {
      calls.push(method);
      await executor.close();
      return [];
    },
  });
  await expect(pending).rejects.toThrow('browser_executor_closed');
  expect(calls).toEqual(['tabs']);
  expect(await executor.close()).toEqual({ confirmed: true });
});

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'paired Windows page starts without the POSIX daemon preflight',
  async () => {
    const lease = { leaseId: 'session-lease', pageId: 'page', incarnation: 'first', navigation: 0 };
    const calls: string[] = [];
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const { op } = (await request.json()) as { op: string };
        calls.push(op);
        const value =
          op === 'acquire' || op === 'confirm'
            ? lease
            : op === 'events'
              ? { cursor: 0, events: [] }
              : op === 'revoke'
                ? { revoked: true }
                : op === 'release'
                  ? { confirmed: true, detached: true }
                  : null;
        return Response.json({ ok: true, value });
      },
    });
    const transport = createDesktopBrowserTransport(
      { driver: createPageDriver },
      { endpoint: 'http://127.0.0.1:' + server.port + '/kite-page', token: 'a'.repeat(72) },
      { sessionId: 'session', executionId: 'job', signal },
      { browserId: 'browser', storeId: async () => 'store', manualDialogs: async () => true },
    );
    try {
      await transport.ready;
      expect(transport.sharedPageIdentity?.()).toEqual({ pageId: 'page', incarnation: 'first' });
    } finally {
      await transport.close();
      await server.stop(true);
    }
    expect(calls).toContain('release');
  },
);
