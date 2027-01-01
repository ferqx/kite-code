import { expect, test } from 'bun:test';
import { createContext, runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { createBrowserGrantRequestId } from '../../../service/src/desktop-browser-authorization';
import {
  type BrowserPagePort,
  NativeBrowserPageHost,
  serializeBrowserPageFailure,
} from '../../electron/browser-page-host';
import { pagePdfLimit, printBrowserPage } from '../../electron/browser-page-pdf';

const scope = { storeId: 'store', sessionId: 'session' };
const pdf = Buffer.from('%PDF-1.7\nbody\n%%EOF\n');
const site = 'https://example.test/page';
async function fixture(mode: 'active' | 'manual' | 'acquiring' = 'active') {
  const host = new NativeBrowserPageHost();
  let event: (method: string, params: unknown) => void = () => {};
  const state = { url: site, title: 'Page', calls: 0, render: async () => pdf };
  const port: BrowserPagePort = {
    id: 'tab',
    scope,
    alive: () => true,
    attach() {},
    detach: () => true,
    async send() {
      throw Error('Unexpected CDP');
    },
    async printPdf(beforePrint) {
      beforePrint();
      state.calls++;
      return state.render();
    },
    async typingCursor() {
      return null;
    },
    onEvent(listener) {
      event = listener;
      return () => {};
    },
    decorate() {},
    changed() {},
    async capture() {
      throw Error('unexpected capture');
    },
    captureMeta() {
      return {};
    },
  };
  const remove = host.add(port);
  host.configureGrantContext({
    selectedScope: () => ({ ...scope, generation: 1, viewSelection: 1 }),
    describe: () => state,
    create() {
      throw Error('unexpected create');
    },
    close() {
      throw Error('unexpected close');
    },
  });
  const grantId = createBrowserGrantRequestId();
  if (mode === 'manual') host.arm(port.id, scope);
  else {
    await host.request({
      op: 'prepareGrant',
      requestId: grantId,
      ...scope,
      executionId: 'tool',
      browserId: 'browser',
      url: site,
    });
    await host.request({
      op: 'commitGrant',
      requestId: grantId,
      executionId: 'tool',
      authorizationDigest: 'a'.repeat(64),
    });
  }
  const { leaseId } = (await host.request({
    op: 'acquire',
    ...scope,
    executionId: 'job',
    browserId: 'browser',
    ...(mode === 'manual' ? {} : { grantId, grantExecutionId: 'tool' }),
  })) as { leaseId: string };
  if (mode !== 'acquiring') await host.request({ op: 'confirm', leaseId });
  const request = { op: 'pagePdf', leaseId, expectedNavigation: 0 };
  return { host, state, port, request, event, remove };
}

test('page PDF uses only the trusted native port and the original authorized site', async () => {
  const { host, state, request } = await fixture();
  const reply = JSON.parse(await host.requestSerialized(request));
  expect(reply).toEqual({
    ok: true,
    value: { data: pdf.toString('base64'), navigation: 0, url: site },
  });
  const large = Buffer.alloc(pagePdfLimit, 32);
  pdf.copy(large);
  large.write('%%EOF', large.length - 5);
  state.render = async () => large;
  expect(JSON.parse(await host.requestSerialized(request)).value.data.length).toBe(
    4 * Math.ceil(pagePdfLimit / 3),
  );
  expect(state.calls).toBe(2);
});

test('no PDF from a manual lease, acquisition, stale observation, held dialog, revoked site, or custom parameters', async () => {
  for (const mode of ['manual', 'acquiring', 'active'] as const) {
    const { host, state, request, event } = await fixture(mode);
    const denied = async (input: unknown) => {
      const error = await host.request(input).catch((e) => e);
      expect(serializeBrowserPageFailure(error, input)).toMatchObject({
        kind: 'not_dispatched',
        op: 'pagePdf',
      });
    };
    if (mode === 'active') {
      for (const extra of [
        { path: 'file' },
        { printBackground: true },
        { headerTemplate: 'x' },
        { expectedNavigation: undefined },
        { expectedNavigation: 1 },
        { expectedNavigation: '0' },
      ])
        await denied({ ...request, ...extra });
      event('Page.javascriptDialogOpening', { type: 'confirm' });
      await denied(request);
      event('Page.javascriptDialogClosed', {});
      state.url = 'https://elsewhere.test/';
      await denied(request);
      state.url = site;
      await host.request({ op: 'clearSiteGrants', ...scope });
    }
    await denied(request);
    expect(state.calls).toBe(0);
  }
});

for (const change of [
  'navigation',
  'url',
  'dialog',
  'site',
  'revoke',
  'dispose',
  'oversize',
  'malformed',
  'error',
] as const)
  test(`page PDF discards the bytes after ${change}`, async () => {
    const { host, port, request, state, event, remove } = await fixture();
    state.render = async () => {
      switch (change) {
        case 'navigation':
          host.navigate(port.id);
          break;
        case 'url':
          state.url = `${site}?changed`;
          break;
        case 'dialog':
          event('Page.javascriptDialogOpening', { type: 'alert' });
          event('Page.javascriptDialogClosed', {});
          break;
        case 'site':
          await host.request({ op: 'clearSiteGrants', ...scope });
          break;
        case 'revoke':
          await host.request({ op: 'revoke', leaseId: request.leaseId });
          break;
        case 'dispose':
          remove();
          break;
        case 'oversize':
          return Buffer.alloc(pagePdfLimit + 1);
        case 'malformed':
          return Buffer.from('not a document');
        case 'error':
          throw Error('secret document text');
      }
      return pdf;
    };
    const error = await host.request(request).catch((e) => e);
    expect(serializeBrowserPageFailure(error, request)).toEqual({
      kind: 'read_failed',
      op: 'pagePdf',
      leaseId: request.leaseId,
    });
    expect(serializeBrowserPageFailure(error, { ...request, op: 'cdp' })).toBeUndefined();
    expect(String(error)).not.toContain('secret');
    expect(state.calls).toBe(1);
  });

test('aborting does not release a running print slot or publish a late result', async () => {
  const { state, host, request } = await fixture();
  const wait = Promise.withResolvers<typeof pdf>();
  state.render = () => wait.promise;
  const stop = new AbortController();
  const first = host.request(request, stop.signal).catch((e) => e);
  stop.abort();
  expect(serializeBrowserPageFailure(await first, request)?.kind).toBe('read_failed');
  await expect(host.request(request)).rejects.toThrow('browser_page_pdf_busy');
  expect(state.calls).toBe(1);
  wait.resolve(pdf);
  await Bun.sleep(1);
  expect(await host.request(request)).toMatchObject({ navigation: 0 });
  expect(state.calls).toBe(2);
});

test('native PDF reads only a protection boolean and always uses fixed print options', async () => {
  for (const fail of [0, 1, 2]) {
    let checks = 0,
      starts = 0;
    const result = printBrowserPage(
      {
        async executeJavaScriptInIsolatedWorld(world, scripts) {
          expect(world).toBe(1004);
          if (!checks) expect(scripts[0]?.code).toContain('one-time-code');
          return ++checks !== fail;
        },
        async printToPDF(options) {
          expect(options).toEqual({ displayHeaderFooter: false, printBackground: true });
          return pdf;
        },
      },
      () => true,
      () => {
        starts++;
      },
    );
    if (fail) await expect(result).rejects.toThrow('browser_page_read_stale');
    else expect(await result).toBe(pdf);
    expect(starts).toBe(fail === 1 ? 0 : 1);
  }
});

for (const mode of [
  'clean',
  'protected',
  'foreign',
  'document',
  'frame',
  'shadow',
  'new shadow',
  'attribute',
  'failed',
  'pending',
]) {
  test(`isolated PDF observation and cleanup: ${mode}`, async () => {
    const dom = new JSDOM('<body><div></div><iframe src="/child"></iframe></body>', { url: site });
    const { document, NodeFilter, MutationObserver, location } = dom.window;
    const host = document.querySelector('div')!;
    const frame = document.querySelector('iframe')!;
    if (mode === 'foreign') frame.src = 'https://other.test/';
    const child = frame.contentDocument!;
    if (!child.documentElement) child.appendChild(child.createElement('html'));
    const shadow = mode === 'new shadow' ? null : host.attachShadow({ mode: 'open' });
    const target =
      mode === 'frame'
        ? child.documentElement
        : mode === 'shadow' || mode === 'protected'
          ? shadow!
          : document.body;
    const input = target.ownerDocument.createElement('input');
    input.autocomplete = 'one-time-code';
    input.value = '123456';
    if (mode === 'protected') target.appendChild(input);
    let active = 0,
      prints = 0;
    class CountingObserver extends MutationObserver {
      connected = false;
      override observe(...args: Parameters<MutationObserver['observe']>) {
        super.observe(...args);
        if (!this.connected) active++;
        this.connected = true;
      }
      override disconnect() {
        if (this.connected) active--;
        this.connected = false;
        super.disconnect();
      }
      override takeRecords() {
        return mode === 'pending' ? [{} as MutationRecord] : super.takeRecords();
      }
    }
    const isolated = createContext({
      document,
      NodeFilter,
      MutationObserver: CountingObserver,
      location,
      setTimeout,
      clearTimeout,
    });
    const original = Object.keys(isolated);
    dom.window.addEventListener('beforeprint', () => target.appendChild(input));
    dom.window.addEventListener('afterprint', () => input.remove());
    try {
      const rendered = printBrowserPage(
        {
          async executeJavaScriptInIsolatedWorld(_, scripts) {
            return runInContext(scripts[0]!.code, isolated);
          },
          async printToPDF() {
            prints++;
            expect(active).toBe(1);
            if (mode === 'failed') throw Error('print failed');
            if (['document', 'frame', 'shadow'].includes(mode)) {
              dom.window.dispatchEvent(new dom.window.Event('beforeprint'));
              dom.window.dispatchEvent(new dom.window.Event('afterprint'));
              expect(input.isConnected).toBe(false);
            }
            if (mode === 'new shadow') host.attachShadow({ mode: 'open' });
            if (mode === 'attribute') {
              host.setAttribute('hidden', '');
              host.removeAttribute('hidden');
            }
            return pdf;
          },
        },
        () => true,
        () => {},
      );
      if (mode === 'clean') expect(await rendered).toBe(pdf);
      else
        await expect(rendered).rejects.toThrow(
          mode === 'failed' ? 'print failed' : 'browser_page_read_stale',
        );
      expect(prints).toBe(mode === 'foreign' || mode === 'protected' ? 0 : 1);
      expect(active).toBe(0);
      expect(Object.keys(isolated)).toEqual(original);
    } finally {
      dom.window.close();
    }
  });
}
