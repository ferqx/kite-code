import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page, type Route } from 'playwright';
import { checkedDownload, transferBrowserFile } from '../../electron/browser-transfer';

const origin = 'https://transfer.invalid';
const html = `<!doctype html><form action="/local" id="form">
  <label for="file">Sample document</label><input type="file" id="file" accept=".txt">
  </form><a download href="/sample.txt" id="link">Download sample</a>
  <script>
    document.cookie='theme=paper; Path=/; Secure; SameSite=Strict';
    window.changes=[];
    for(const name of ['input','change'])document.addEventListener(name,e=>changes.push(e.type));
  </script>`;
type Dialogs = Parameters<typeof transferBrowserFile>[5];
type TransferState = {
  dispatches: number;
  current: boolean;
  respond: (route: Route) => Promise<void>;
  afterSignature?: () => Promise<void>;
};
async function withPage(
  run: (fixture: {
    page: Page;
    state: TransferState;
    transfer: (
      kind: 'upload' | 'download',
      dialogs?: Dialogs,
      backendNodeId?: number,
    ) => ReturnType<typeof transferBrowserFile>;
  }) => Promise<void>,
) {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    chromiumSandbox: true,
    timeout: 12000,
  });
  try {
    const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
    const page = await context.newPage();
    const state: TransferState = {
      dispatches: 0,
      current: true,
      respond: async (route: Route) => route.abort(),
    };
    await context.route('**/*', async (route) => {
      if (route.request().url() === origin + '/')
        return route.fulfill({ contentType: 'text/html', body: html });
      return state.respond(route);
    });
    await page.goto(origin + '/');
    const cdp = await context.newCDPSession(page);
    const contents = {
      getURL: () => page.url(),
      debugger: {
        async sendCommand(method: string, params: Record<string, unknown>) {
          const reply = await cdp.send(method as never, params as never);
          if (method === 'Runtime.callFunctionOn' && state.afterSignature) {
            const change = state.afterSignature;
            delete state.afterSignature;
            await change();
          }
          return reply;
        },
      } as unknown as Electron.Debugger,
    };
    const parent = { isDestroyed: () => false } as Electron.BaseWindow;
    async function transfer(
      kind: 'upload' | 'download',
      dialogs = {} as Dialogs,
      backendNodeId?: number,
    ) {
      const { root } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: kind === 'upload' ? '#file' : '#link',
      });
      const { node } = await cdp.send('DOM.describeNode', { nodeId });
      return transferBrowserFile(
        contents,
        parent,
        { kind, backendNodeId: backendNodeId ?? node.backendNodeId },
        () => state.current,
        () => {
          state.dispatches++;
        },
        dialogs,
      );
    }
    await run({ page, state, transfer });
  } finally {
    await browser.close();
  }
}
async function refusal(request: Promise<unknown>) {
  const reason = await request.then(
    () => null,
    (e: unknown) => (e instanceof Error ? e.message : 'unexpected'),
  );
  expect(reason).toMatch(/^browser_page_/);
  return reason;
}

test('offline Chrome binds a chosen upload to the original label, form and input until confirmation', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-transfer-')));
  const path = join(dir, 'sample.txt');
  const content = 'fixture only 你好';
  writeFileSync(path, content);
  try {
    await withPage(async ({ page, state, transfer }) => {
      const requests: string[] = [];
      state.respond = async (route) => {
        requests.push(route.request().url());
        await route.abort();
      };
      for (const mode of [
        'label',
        'form',
        'input',
        'cancel picker',
        'cancel confirmation',
        'success',
      ]) {
        await page.reload();
        let opened = 0,
          confirmed = 0;
        const dialogs: Dialogs = {
          async showOpenDialog() {
            opened++;
            return {
              canceled: mode === 'cancel picker',
              filePaths: mode === 'cancel picker' ? [] : [path],
            };
          },
          async showMessageBox(
            parentOrOptions: Electron.BaseWindow | Electron.MessageBoxOptions,
            supplied?: Electron.MessageBoxOptions,
          ) {
            const options = supplied ?? (parentOrOptions as Electron.MessageBoxOptions);
            confirmed++;
            expect(options.detail).toContain(origin);
            expect(options.detail).toContain('sample.txt');
            expect(options.detail).not.toContain(dir);
            await page.evaluate((mode) => {
              const field = document.querySelector('#file')!;
              if (mode === 'label')
                document.querySelector('label')!.textContent = 'Different purpose';
              if (mode === 'form') {
                const old = document.querySelector('form')!;
                const replacement = old.cloneNode(false) as HTMLFormElement;
                replacement.append(...Array.from(old.childNodes));
                old.replaceWith(replacement);
              }
              if (mode === 'input') field.replaceWith(field.cloneNode());
            }, mode);
            return { response: mode === 'cancel confirmation' ? 0 : 1, checkboxChecked: false };
          },
        };
        if (mode === 'success') {
          expect(await transfer('upload', dialogs)).toEqual({
            selected: true,
            bytes: Buffer.byteLength(content),
            mediaType: 'text/plain',
          });
        } else {
          expect(await refusal(transfer('upload', dialogs))).toBe(
            mode.startsWith('cancel') ? 'browser_page_upload_cancelled' : 'browser_page_read_stale',
          );
        }
        expect(opened).toBe(1);
        expect(confirmed).toBe(mode === 'cancel picker' ? 0 : 1);
        const success = mode === 'success';
        expect(state.dispatches).toBe(success ? 1 : 0);
        expect(
          await page.evaluate(async () => {
            const file = document.querySelector<HTMLInputElement>('#file')!.files?.[0];
            return {
              events: (window as unknown as { changes: string[] }).changes,
              file: file ? [file.name, await file.text()] : null,
            };
          }),
        ).toEqual({
          events: success ? ['input', 'change'] : [],
          file: success ? ['sample.txt', content] : null,
        });
      }
      expect(requests).toEqual([]);
    });
  } finally {
    unlinkSync(path);
    rmdirSync(dir);
  }
}, 60000);

test('offline Chrome downloads once as the page, without forwarding a redirect or accepting a changed target', async () => {
  await withPage(async ({ page, state, transfer }) => {
    const requests: { url: string; method: string; headers: Record<string, string> }[] = [];
    const body = 'ordinary sample';
    for (const mode of [
      'success',
      'redirect',
      'wrong mime',
      'html',
      'large',
      'changed',
      'replaced',
      'stale',
    ]) {
      await page.reload();
      state.current = true;
      state.respond = async (route) => {
        const request = route.request();
        requests.push({
          url: request.url(),
          method: request.method(),
          headers: await request.allHeaders(),
        });
        if (request.url() !== origin + '/sample.txt') return route.abort();
        if (mode === 'redirect')
          return route.fulfill({
            status: 302,
            headers: { location: 'https://other.invalid/next.txt' },
          });
        if (mode === 'changed')
          await page.locator('#link').evaluate((el) => el.setAttribute('href', '/changed.txt'));
        if (mode === 'replaced')
          await page.locator('#link').evaluate((el) => el.replaceWith(el.cloneNode(true)));
        if (mode === 'stale') state.current = false;
        return route.fulfill({
          contentType: mode === 'wrong mime' ? 'image/png' : 'text/plain; charset=UTF-8',
          body:
            mode === 'html'
              ? '<html>not a file</html>'
              : mode === 'large'
                ? Buffer.alloc(4194305, 65)
                : body,
        });
      };
      const before = state.dispatches;
      if (mode === 'success') {
        expect(await transfer('download')).toEqual({
          name: 'download.txt',
          mediaType: 'text/plain',
          bytes: body.length,
          data: Buffer.from(body).toString('base64'),
        });
      } else await refusal(transfer('download'));
      expect(state.dispatches).toBe(before + 1);
      expect(requests).toHaveLength(1);
      const request = requests.pop()!;
      expect(request.url).toBe(origin + '/sample.txt');
      expect(request.method).toBe('GET');
      expect(request.headers.cookie).toBe('theme=paper');
      expect(request.headers.authorization).toBeUndefined();
      expect(request.headers.referer).toBeUndefined();
      expect(page.url()).toBe(origin + '/');
    }
    state.current = true;
    const before = state.dispatches;
    for (const href of [
      'https://other.invalid/object.txt',
      '/unsafe.txt?query=1',
      '/unknown.bin',
      'data:text/plain,sample',
    ]) {
      await page.locator('#link').evaluate((el, value) => el.setAttribute('href', value), href);
      expect(await refusal(transfer('download'))).toBe('browser_page_transfer_invalid');
    }
    await page.locator('#link').evaluate((el) => {
      el.setAttribute('href', '/sample.txt');
      el.removeAttribute('download');
    });
    expect(await refusal(transfer('download'))).toBe('browser_page_transfer_invalid');
    expect(state.dispatches).toBe(before);
    const missing = await transfer('download', undefined, 2147483647).then(
      () => false,
      () => true,
    );
    expect(missing).toBe(true);
    expect(state.dispatches).toBe(before);
    await page.reload();
    state.afterSignature = async () => {
      await page.locator('#link').evaluate((el) => el.setAttribute('href', '/different.txt'));
    };
    await refusal(transfer('download'));
    expect(state.afterSignature).toBeUndefined();
    expect(requests).toEqual([]);
  });
}, 60000);

test('download validation rejects ambiguous encodings, mismatched types and oversized bytes', () => {
  for (const [suffix, mediaType, bytes] of [
    ['txt', 'text/plain', Buffer.from([0xff])],
    ['txt', 'text/plain', Buffer.from('a\0b')],
    ['json', 'application/json', Buffer.from('not JSON')],
    ['pdf', 'application/pdf', Buffer.from('not PDF')],
    ['png', 'image/png', Buffer.from('not PNG')],
    ['jpg', 'image/jpeg', Buffer.from('not JPEG')],
    ['txt', 'text/plain', Buffer.alloc(4194305, 65)],
    ['txt', 'text/html', Buffer.from('hello')],
  ] as const)
    expect(() =>
      checkedDownload({ mediaType, data: bytes.toString('base64') }, origin + '/sample.' + suffix),
    ).toThrow('browser_page_download_invalid');
  expect(() =>
    checkedDownload({ mediaType: 'text/plain', data: 'YQ' }, origin + '/sample.txt'),
  ).toThrow('browser_page_download_invalid');
});

test('offline Chrome reads an existing Blob link exactly once without exposing its URL or name', async () => {
  await withPage(async ({ page, state, transfer }) => {
    let network = 0;
    state.respond = async (route) => {
      network++;
      await route.abort();
    };
    const prepare = (name: string, type = 'text/plain', large = false) =>
      page.locator('#link').evaluate(
        (el, args) => {
          const a = el as HTMLAnchorElement;
          if (a.href.startsWith('blob:')) URL.revokeObjectURL(a.href);
          a.download = args.name;
          a.href = URL.createObjectURL(
            new Blob([args.large ? 'a'.repeat(4194305) : 'sample content'], { type: args.type }),
          );
        },
        { name, type, large },
      );
    for (const name of ['private-name.txt', '']) {
      await prepare(name);
      const before = state.dispatches;
      const result = await transfer('download');
      expect(result).toEqual({
        name: 'download.txt',
        mediaType: 'text/plain',
        data: Buffer.from('sample content').toString('base64'),
        bytes: 14,
      });
      expect(state.dispatches - before).toBe(1);
      expect(JSON.stringify(result)).not.toMatch(/blob:|private-name/);
    }
    for (const [name, type, large] of [
      ['wrong.png', 'text/plain', false],
      ['unknown.txt', 'application/octet-stream', false],
      ['private.txt', 'text/plain', true],
      ['invalid.json', 'application/json', false],
      ['unknown.bin', 'text/plain', false],
    ] as const) {
      await prepare(name, type, large);
      await refusal(transfer('download'));
    }
    for (const mode of ['changed', 'revoked', 'renamed', 'cancelled', 'replaced']) {
      await prepare('report.txt');
      const before = state.dispatches;
      state.afterSignature = async () => {
        if (mode === 'cancelled') {
          state.current = false;
          return;
        }
        await page.locator('#link').evaluate((el, mode) => {
          const a = el as HTMLAnchorElement;
          if (mode === 'changed') {
            const original = a.href;
            a.href = '/unexpected.txt';
            a.href = original;
          }
          if (mode === 'revoked') URL.revokeObjectURL(a.href);
          if (mode === 'renamed') a.download = 'another.txt';
          if (mode === 'replaced') a.replaceWith(a.cloneNode(true));
        }, mode);
      };
      await refusal(transfer('download'));
      expect(state.dispatches - before).toBeLessThanOrEqual(1);
      state.current = true;
    }
    const before = state.dispatches;
    for (const address of [
      'blob:https://other.invalid/00000000-0000-4000-8000-000000000001',
      'blob:null/00000000-0000-4000-8000-000000000001',
      'blob:file:///tmp/test',
      'blob:https://transfer.invalid/00000000-0000-4000-8000-000000000001?redirect=1',
    ]) {
      await page
        .locator('#link')
        .evaluate((el, address) => el.setAttribute('href', address), address);
      await expect(transfer('download')).rejects.toThrow('browser_page_transfer_invalid');
    }
    expect(state.dispatches).toBe(before);
    expect(network).toBe(0);
  });
}, 90000);

test('offline Chrome commits one complete file list only after review of an unchanged multiple control', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-multiple-')));
  const paths = [join(dir, 'first.txt'), join(dir, 'second.txt')];
  writeFileSync(paths[0]!, 'first');
  writeFileSync(paths[1]!, 'second');
  try {
    await withPage(async ({ page, state, transfer }) => {
      for (const mode of [
        'single',
        'deny',
        'multiple-changed',
        'accept-changed',
        'changed-back',
        'changed-file',
        'success',
      ]) {
        await page.reload();
        if (mode !== 'single')
          await page.locator('#file').evaluate((el) => el.setAttribute('multiple', ''));
        let reviews = 0;
        const dialogs: Dialogs = {
          async showOpenDialog(
            _parent: Electron.BaseWindow | Electron.OpenDialogOptions,
            options?: Electron.OpenDialogOptions,
          ) {
            expect(options?.properties?.includes('multiSelections')).toBe(mode !== 'single');
            return { canceled: false, filePaths: paths };
          },
          async showMessageBox(
            _parent: Electron.BaseWindow | Electron.MessageBoxOptions,
            options?: Electron.MessageBoxOptions,
          ) {
            reviews++;
            expect(options?.detail).toContain(origin);
            expect(options?.detail).toContain('first.txt');
            expect(options?.detail).toContain('second.txt');
            expect(options?.detail).not.toContain(dir);
            if (mode === 'changed-file') writeFileSync(paths[1]!, 'edited');
            if (
              mode === 'multiple-changed' ||
              mode === 'changed-back' ||
              mode === 'accept-changed'
            ) {
              await page.locator('#file').evaluate((el, action) => {
                if (action === 'accept-changed') el.setAttribute('accept', '.png');
                else el.removeAttribute('multiple');
                if (action === 'changed-back') el.setAttribute('multiple', '');
              }, mode);
            }
            return { response: mode === 'deny' ? 0 : 1, checkboxChecked: false };
          },
        };
        const success = mode === 'success';
        if (success)
          expect(await transfer('upload', dialogs)).toEqual({
            selected: true,
            count: 2,
            bytes: 11,
          });
        else await refusal(transfer('upload', dialogs));
        expect(reviews).toBe(mode === 'single' ? 0 : 1);
        expect(state.dispatches).toBe(success ? 1 : 0);
        const receipt = await page.evaluate(async () => {
          const input = document.querySelector<HTMLInputElement>('#file')!;
          const files = Array.from(input.files ?? []);
          return {
            events: Reflect.get(window, 'changes'),
            contents: await Promise.all(files.map((file) => file.text())),
          };
        });
        expect(receipt).toEqual(
          success
            ? { events: ['input', 'change'], contents: ['first', 'edited'] }
            : { events: [], contents: [] },
        );
      }
    });
  } finally {
    for (const path of paths) unlinkSync(path);
    rmdirSync(dir);
  }
}, 90000);
