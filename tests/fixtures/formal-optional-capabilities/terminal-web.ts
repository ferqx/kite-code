import { expect } from 'bun:test';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

interface Message {
  id: string;
  role: string;
  content: string;
}

// Use the same Playwright installation as the Web live-session fixture.
export async function observeTerminalWeb(root: string, origin: string, messages: Message[]) {
  const desktop = createRequire(join(import.meta.dir, '../../../apps/desktop/package.json'));
  const { chromium } = desktop('playwright');
  const browser = await chromium.launch({
    headless: true,
    chromiumSandbox: true,
    ...(existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors: string[] = [];
    const reads: string[] = [];
    page.on('pageerror', (error: Error) => errors.push(error.message));
    page.on(
      'request',
      (request: { url(): string; method(): string; headers(): Record<string, string> }) => {
        const url = new URL(request.url());
        if (url.origin !== origin || 'authorization' in request.headers())
          errors.push(`unexpected browser request ${url.pathname}`);
        if (
          request.method() !== 'GET' &&
          !(request.method() === 'POST' && url.pathname === '/browser/session')
        )
          errors.push(`${request.method()} ${url.pathname}`);
        if (url.pathname.startsWith('/browser/v1/')) reads.push(url.pathname);
      },
    );
    const session = '/browser/v1/sessions/formal-session';
    const observe = async (stage: string, action: () => Promise<unknown>) => {
      const response = page.waitForResponse(
        (response: { url(): string; status(): number }) =>
          new URL(response.url()).pathname ===
            session + (stage === 'refresh' ? '/view' : '/messages') && response.status() === 200,
      );
      await Promise.all([response, action()]);
      const history = page.getByRole('region', { name: 'History', exact: true });
      const articles = history.getByRole('article');
      await articles.last().waitFor();
      await page.locator('section[aria-label="History"][aria-busy="false"]').waitFor();
      expect(await page.getByRole('main').getByRole('status').allTextContents()).toEqual([]);
      expect(
        await articles.evaluateAll((nodes: HTMLElement[]) =>
          nodes.map((node) => ({ id: node.dataset.messageId, role: node.dataset.messageRole })),
        ),
      ).toEqual(messages.map(({ id, role }) => ({ id, role })));
      for (const [index, message] of messages.entries()) {
        const article = articles.nth(index);
        await article.getByText(message.content, { exact: true }).waitFor();
        expect((await article.innerText()).split(message.content)).toHaveLength(2);
      }
      expect(
        await page.locator('textarea,input:not([type=hidden]),[contenteditable=true]').count(),
      ).toBe(0);
      expect(errors).toEqual([]);
      await history.screenshot({ path: join(root, `web-${stage}.png`) });
      if (stage === 'open') {
        await articles.first().scrollIntoViewIfNeeded();
        await history.screenshot({ path: join(root, 'web-earlier.png') });
      }
    };
    await observe('open', () => page.goto(`${origin}/sessions/formal-session`));
    const cookies = await page.context().cookies();
    expect(cookies).toContainEqual(
      expect.objectContaining({
        name: expect.stringMatching(/^kite_web_/),
        httpOnly: true,
        sameSite: 'Strict',
      }),
    );
    await observe('refresh', () =>
      page.getByRole('button', { name: 'Refresh history', exact: true }).click(),
    );
    await observe('reload', () => page.reload());
    expect(reads.filter((route) => route === `${session}/messages`)).toHaveLength(2);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}
