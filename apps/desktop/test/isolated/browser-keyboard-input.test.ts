import { expect, test } from 'bun:test';
import type { Json } from '@kite-ai/agent/extensions';
import { chromium } from 'playwright';
import { createPageDriver } from '../../../service/src/browser-script/page-driver';

test('real Chrome guards current selection and dispatches actual key pairs, panel scroll, highlight and modified clicks', async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    chromiumSandbox: true,
    timeout: 12000,
  });
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 800, height: 600 } });
    await page.setContent(`<!doctype html><label>City<input id="city" value="abcd"></label>
    <label>Other<input id="other"></label>
    <label>Private<input autocomplete="one-time-code" id="secret"></label>
    <button>Action</button>
    <div aria-label="Region" role="listbox" style="height:100px;width:200px;overflow:auto"><div style="height:500px;width:700px">long</div></div>
    <script>
     const log=[]; const city=document.querySelector('#city');
     for(const kind of ['keydown','keyup','input','mousedown','mouseup','wheel'])document.addEventListener(kind,e=>{
       log.push([kind,e.key||'',e.button??null,e.shiftKey||false,e.ctrlKey||false,e.deltaX||0,e.deltaY||0])
     },true);
     city.onkeydown=e=>{
       if(e.key==='q')document.querySelector('#other').focus();
       if(e.key==='x')city.setSelectionRange(0,0);
       if(e.key==='z')e.preventDefault();
     };
    </script>`);
    const session = await page.context().newCDPSession(page);
    const driver = createPageDriver({
      async read() {
        return { url: page.url(), navigation: 1, title: 'Form' };
      },
      async send(method, params, signal, navigation) {
        signal.throwIfAborted();
        expect(navigation).toBe(1);
        return session.send(method as never, params as never);
      },
    });
    const signal = AbortSignal.timeout(85000);
    const request = (command: Record<string, Json>, scope = signal) =>
      driver.request(command, scope);
    async function find(name: string) {
      const view = (await request({ action: 'snapshot' })) as {
        data: { refs: Record<string, { name: string }> };
      };
      const ref = Object.entries(view.data.refs).find(([, node]) => node.name === name);
      expect(ref).toBeDefined();
      return `@${ref![0]}`;
    }
    const field = page.locator('#city');
    const log = () => page.evaluate(() => Reflect.get(window, 'testEvents') as unknown[][]);
    await page.evaluate('window.testEvents=log');
    await field.focus();
    await field.evaluate((el) => (el as HTMLInputElement).setSelectionRange(1, 3));
    await request({ action: 'keyboard', mode: 'insert', value: '+', selector: await find('City') });
    expect(await field.inputValue()).toBe('a+d');
    expect((await log()).map((row) => row[0])).toEqual(['input']);
    await request({
      action: 'keyboard',
      mode: 'type',
      value: 'Ab',
      delayMs: 5,
      selector: await find('City'),
    });
    expect(await field.inputValue()).toBe('a+Abd');
    expect((await log()).slice(1).map((row) => row.slice(0, 2))).toEqual([
      ['keydown', 'A'],
      ['input', ''],
      ['keyup', 'A'],
      ['keydown', 'b'],
      ['input', ''],
      ['keyup', 'b'],
    ]);
    await request({
      action: 'type',
      clear: true,
      delayMs: 1,
      value: 'OK',
      selector: await find('City'),
    });
    expect(await field.inputValue()).toBe('OK');
    await request({ action: 'type', clear: false, value: '!', selector: await find('City') });
    expect(await field.inputValue()).toBe('OK!');
    for (const key of ['x', 'z', 'q']) {
      await field.focus();
      await field.evaluate((el) => (el as HTMLInputElement).setSelectionRange(2, 2));
      await expect(
        request({
          action: 'keyboard',
          mode: 'type',
          value: `${key}R`,
          selector: await find('City'),
        }),
      ).rejects.toMatchObject({ dispatched: true });
      expect(await field.inputValue()).toBe('OK!');
      expect(await page.locator('#other').inputValue()).toBe('');
    }
    await expect(
      request({ action: 'keyboard', mode: 'insert', value: 'bad', selector: await find('City') }),
    ).rejects.toMatchObject({ dispatched: false });
    await page.locator('#secret').focus();
    await expect(
      request({
        action: 'keyboard',
        mode: 'insert',
        value: 'bad',
        selector: await find('Private'),
      }),
    ).rejects.toMatchObject({ dispatched: false });
    expect(await page.locator('#secret').inputValue()).toBe('');
    await request({
      action: 'click',
      button: 'middle',
      modifiers: ['Control', 'Shift'],
      selector: await find('Action'),
    });
    expect(
      (await log())
        .filter((row) => String(row[0]).startsWith('mouse'))
        .map((row) => row.slice(0, 5)),
    ).toEqual([
      ['mousedown', '', 1, true, true],
      ['mouseup', '', 1, true, true],
    ]);
    const panel = page.getByRole('listbox');
    await request({
      action: 'scroll',
      direction: 'down',
      amount: 44,
      selector: await find('Region'),
    });
    expect(await panel.evaluate((el) => el.scrollTop)).toBe(44);
    await request({ action: 'wheel', dx: 12, dy: 18 });
    await page.waitForFunction(() =>
      Reflect.get(window, 'testEvents').some((e: unknown[]) => e[0] === 'wheel'),
    );
    expect((await log()).find((row) => row[0] === 'wheel')!.slice(-2)).toEqual([12, 18]);
    const original = await panel.boundingBox();
    const cancel = new AbortController();
    const highlight = request(
      { action: 'highlight', selector: await find('Region'), durationMs: 5000 },
      cancel.signal,
    ).catch((e) => e);
    await page.waitForFunction(() => document.getAnimations().length === 1);
    expect(await panel.boundingBox()).toEqual(original);
    cancel.abort();
    expect(await highlight).toBeInstanceOf(Error);
    expect(await panel.evaluate((el) => el.getAnimations().length)).toBe(0);
    await driver.dispose();
  } finally {
    await browser.close();
  }
}, 100000);
