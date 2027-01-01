import { expect, test } from 'bun:test';
import { chromium } from 'playwright';
import { createFrameReader } from '../../../service/src/browser-script/frame-observation';

test('direct child actions stay inside the same visible frame and exact form controls', async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    chromiumSandbox: true,
    timeout: 12000,
  });
  try {
    const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
    const page = await context.newPage();
    const origin = 'https://child-action.invalid';
    await context.route('**/*', async (route) => {
      const url = route.request().url();
      if (url === `${origin}/`)
        return route.fulfill({
          contentType: 'text/html',
          body: '<title>Parent</title><input aria-label="City"><iframe width="650" height="400" name="ticket" src="/child"></iframe>',
        });
      if (url === `${origin}/child`)
        return route.fulfill({
          contentType: 'text/html',
          body: `<title>Ticket</title>
    <label>City<input id="city" placeholder="Where"></label>
    <label><input type="checkbox">Fast</label><select aria-label="Mode"><option>Car</option><option>Train</option></select>
    <button onclick="this.dataset.done='yes'">Run</button><button disabled>Disabled</button>
    <label>Protected<input type="password"></label>
    <label>Redirect<input onfocus="document.querySelector('#city').focus()"></label>
    <button>Duplicate</button><button>Duplicate</button>`,
        });
      await route.abort();
    });
    await page.goto(`${origin}/`);
    const session = await context.newCDPSession(page);
    const read = createFrameReader({
      async read() {
        return { url: page.url(), title: 'Parent', navigation: 1 };
      },
      async send(method, params, signal, navigation) {
        signal.throwIfAborted();
        expect(navigation).toBe(1);
        expect(method.startsWith('Input.')).toBe(false);
        return session.send(method as never, params as never);
      },
    });
    const signal = AbortSignal.timeout(50000);
    const view = (await read({ name: 'ticket' }, signal)) as { token: string };
    const frame = page.frame({ name: 'ticket' })!;
    const label = (value: string) => ({ kind: 'label', value });
    const button = (name: string) => ({ role: 'button', name });
    const act = (
      locator: Record<string, string>,
      action: string,
      args: Record<string, string | string[]> = {},
    ) => read.action(view.token, locator, { action, ...args }, signal);
    expect(await act(button('Duplicate'), 'count')).toEqual({ value: 2 });
    await expect(act(button('Duplicate'), 'click')).rejects.toThrow('browser_locator_ambiguous');
    expect(await act(button('Disabled'), 'isEnabled')).toEqual({ value: false });
    expect(await act(button('Run'), 'getText')).toEqual({ value: 'Run' });
    expect(await act(label('City'), 'isVisible')).toEqual({ value: true });
    expect(await act(label('City'), 'getAttribute', { attribute: 'placeholder' })).toEqual({
      value: 'Where',
    });
    expect(await act(label('City'), 'fill', { value: 'Hang' })).toEqual({ inputDispatched: true });
    expect(await act(label('City'), 'type', { value: 'zhou' })).toEqual({ inputDispatched: true });
    expect(await frame.locator('#city').inputValue()).toBe('Hangzhou');
    expect(await page.locator('input').inputValue()).toBe('');
    expect(await act(label('Fast'), 'check')).toEqual({ inputDispatched: true });
    expect(await act(label('Fast'), 'isChecked')).toEqual({ value: true });
    expect(await act(label('Fast'), 'check')).toEqual({ inputDispatched: false });
    expect(await act(label('Fast'), 'uncheck')).toEqual({ inputDispatched: true });
    expect(await act(label('Mode'), 'select', { values: ['Train'], by: 'label' })).toEqual({
      inputDispatched: true,
    });
    expect(await frame.locator('select').inputValue()).toBe('Train');
    expect(await act(label('City'), 'getValue')).toEqual({ value: { matchesLastFill: true } });
    expect(await act(label('Mode'), 'getValue')).toEqual({ value: { matchesLastSelection: true } });
    expect(await act(label('Protected'), 'getValue')).toEqual({ value: { verified: false } });
    await frame.locator('select').evaluate((el) => {
      (el as HTMLSelectElement).selectedIndex = -1;
    });
    expect(await act(label('Mode'), 'getValue')).toEqual({
      value: { matchesLastSelection: false },
    });
    await expect(act(label('Protected'), 'fill', { value: 'secret' })).rejects.toThrow();
    await page.addStyleTag({
      content: 'body::before{content:"";position:fixed;inset:0;background:black;z-index:5}',
    });
    await expect(act(button('Run'), 'click')).rejects.toThrow('browser_element_unavailable');
    expect(await frame.getByText('Run').getAttribute('data-done')).toBeNull();
    await page.addStyleTag({ content: 'body::before{display:none}' });
    expect(await act(button('Run'), 'click')).toEqual({ inputDispatched: true });
    expect(await frame.getByText('Run').getAttribute('data-done')).toBe('yes');
    await expect(act(label('Redirect'), 'type', { value: 'wrong' })).rejects.toMatchObject({
      dispatched: true,
    });
    expect(await frame.locator('#city').inputValue()).toBe('Hangzhou');
    await frame.locator('#city').evaluate((el) => el.replaceWith(el.cloneNode()));
    await expect(act(label('City'), 'fill', { value: 'wrong' })).rejects.toThrow(
      'browser_stale_element',
    );
  } finally {
    await browser.close();
  }
}, 65000);
