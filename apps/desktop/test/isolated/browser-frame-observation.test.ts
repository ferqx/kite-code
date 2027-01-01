import { expect, test } from 'bun:test';
import { chromium } from 'playwright';
import { createFrameReader } from '../../../service/src/browser-script/frame-observation';

test('offline Chrome scopes AX reads to one same-origin child and retires the token on reload', async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    chromiumSandbox: true,
    timeout: 12000,
  });
  try {
    const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
    const page = await context.newPage();
    const root = 'https://frames.invalid/';
    await context.route('**/*', async (route) => {
      const url = route.request().url();
      if (url === root)
        return route.fulfill({
          contentType: 'text/html',
          body: '<title>Parent</title><iframe name="ticket" src="/child"></iframe><iframe name="opaque" sandbox src="/hidden"></iframe>',
        });
      if (url === `${root}child` || url === `${root}hidden`)
        return route.fulfill({
          contentType: 'text/html',
          body: '<title>Ticket</title><label>City<input value="private-value"></label><button>Ready</button>',
        });
      await route.abort();
    });
    await page.goto(root);
    const session = await context.newCDPSession(page);
    const read = createFrameReader({
      async read() {
        return { url: page.url(), title: await page.title(), navigation: 1 };
      },
      async send(method, params, signal, navigation) {
        signal.throwIfAborted();
        expect(navigation).toBe(1);
        expect(['Page.getFrameTree', 'Accessibility.getFullAXTree']).toContain(method);
        return session.send(method as never, params as never);
      },
    });
    const signal = AbortSignal.timeout(15000);
    const view = (await read({ name: 'ticket' }, signal)) as { token: string; snapshot: string };
    expect(view).toMatchObject({ url: `${root}child`, title: 'Ticket', truncated: false });
    expect(view.snapshot).toContain('Ready');
    expect(view.snapshot).not.toContain('private-value');
    expect(view.snapshot).not.toContain('[ref=');
    expect(await read({ token: view.token }, signal)).toEqual(view);
    await expect(read({ name: 'opaque' }, signal)).rejects.toThrow(
      /browser_(locator_not_found|frame_unavailable)/,
    );
    await page.frame({ name: 'ticket' })!.goto(`${root}child`);
    await expect(read({ token: view.token }, signal)).rejects.toThrow(
      'browser_page_observation_changed',
    );
  } finally {
    await browser.close();
  }
}, 35000);
