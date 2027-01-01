import { expect, test } from 'bun:test';
import { chromium } from 'playwright';
import { withCapturePrivacy } from '../../electron/browser-capture-privacy';

test('formal screenshot privacy fails closed when an isolated acknowledgement is missing', async () => {
  for (const rejectAfter of [false, true]) {
    let checks = 0,
      copies = 0;
    const port = {
      async executeJavaScriptInIsolatedWorld() {
        checks++;
        return checks === 1 && rejectAfter ? true : undefined;
      },
    };
    await expect(
      withCapturePrivacy(
        port,
        'cursor',
        () => true,
        async () => {
          copies++;
          return 'private';
        },
      ),
    ).rejects.toThrow('browser_capture_protected');
    expect(copies).toBe(rejectAfter ? 1 : 0);
    expect(checks).toBe(2);
  }
});

test('real Chromium guards the source of formal PNG and clipped screenshots across documents and shadows', async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    chromiumSandbox: true,
    timeout: 12000,
  });
  try {
    const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
    const page = await context.newPage();
    const origin = 'https://capture.invalid';
    await context.route('**/*', (route) => {
      const url = route.request().url();
      if (url === `${origin}/`)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!DOCTYPE html><title>Form</title>
     <label>City<input value="Hangzhou"></label>
     <iframe src="/child"></iframe><div id="nested"></div><div id="cursor"></div>
     <script>
       document.querySelector('#nested').attachShadow({mode:'open'}).innerHTML='<button>Confirm</button>';
       document.querySelector('#cursor').attachShadow({mode:'open'}).innerHTML='<svg><path /></svg>';
     </script>`,
        });
      if (url === `${origin}/child` || url === 'https://other.invalid/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<label>Destination<input value="Beijing"></label>',
        });
      return route.abort();
    });
    await page.goto(`${origin}/`);
    const session = await context.newCDPSession(page);
    const { frameTree } = await session.send('Page.getFrameTree');
    const { executionContextId } = await session.send('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id,
      worldName: 'capture.guard',
    });
    const port = {
      async executeJavaScriptInIsolatedWorld(world: number, scripts: Electron.WebSource[]) {
        expect(world).toBe(1004);
        const result = await session.send('Runtime.evaluate', {
          contextId: executionContextId,
          expression: scripts[0]!.code,
          returnByValue: true,
        });
        expect(result.exceptionDetails).toBeUndefined();
        expect(typeof result.result.value).toBe('boolean');
        return result.result.value;
      },
    };
    let captures = 0;
    const capture = async (during?: () => Promise<unknown>) =>
      withCapturePrivacy(
        port,
        'cursor',
        () => true,
        async () => {
          captures++;
          await during?.();
          const result = await session.send('Page.captureScreenshot', {
            format: 'png',
            fromSurface: true,
            captureBeyondViewport: false,
          });
          return result.data.length;
        },
      );
    expect(
      await capture(() =>
        page.evaluate(() => document.querySelector('#cursor')!.shadowRoot!.replaceChildren()),
      ),
    ).toBeGreaterThan(0);
    const blocked = async () => {
      const before = captures;
      await expect(capture()).rejects.toThrow('browser_capture_protected');
      expect(captures).toBe(before);
    };
    const child = page.frames().find((frame) => frame.url() === `${origin}/child`)!;
    await child.locator('input').evaluate((el) => el.setAttribute('autocomplete', 'one-time-code'));
    await blocked();
    await child.locator('input').evaluate((el) => el.removeAttribute('autocomplete'));
    await page.evaluate(
      () =>
        (document
          .querySelector('#nested')!
          .shadowRoot!.appendChild(document.createElement('input')).type = 'password'),
    );
    await blocked();
    await page.evaluate(() =>
      document.querySelector('#nested')!.shadowRoot!.querySelector('input')!.remove(),
    );
    await page.evaluate(() =>
      document.body.insertAdjacentHTML('beforeend', '<p>短信验<b>证</b>码 123456</p>'),
    );
    await blocked();
    await page.locator('p').evaluate((el) => el.remove());
    await page.locator('input').evaluate((el) => el.setAttribute('type', 'password'));
    await blocked();
    await page.locator('input').evaluate((el) => el.removeAttribute('type'));
    await expect(
      capture(() =>
        child.evaluate(() => {
          const field = document.createElement('input');
          field.type = 'password';
          document.body.appendChild(field);
          field.remove();
        }),
      ),
    ).rejects.toThrow('browser_capture_protected');
    await expect(
      capture(() =>
        page.locator('input').evaluate((el) => {
          (el as HTMLInputElement).value = 'other';
        }),
      ),
    ).rejects.toThrow('browser_capture_protected');
    expect(await capture()).toBeGreaterThan(0);
    await child.goto('https://other.invalid/');
    await blocked();
  } finally {
    await browser.close();
  }
}, 55000);
