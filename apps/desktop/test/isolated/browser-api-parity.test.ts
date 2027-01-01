import { expect, test } from 'bun:test';
import type { Json } from '@kite-ai/agent/extensions';
import { chromium } from 'playwright';
import { createPageDriver } from '../../../service/src/browser-script/page-driver';

test('real Chromium driver resolves synthetic controls, appends once, double clicks and waits for the resulting state', async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    chromiumSandbox: true,
    timeout: 12000,
  });
  try {
    const context = await browser.newContext({
      offline: true,
      serviceWorkers: 'block',
      viewport: { width: 800, height: 600 },
    });
    const page = await context.newPage();
    await context.route('**/*', (route) => route.abort());
    await page.setContent(`<main><h1>Form</h1>
      <label for="city">City</label><input id="city" value="Old" placeholder="Where" data-testid="destination">
      <button type="button">Apply</button><label><input type="checkbox" checked disabled>Saved</label>
      <label><input type="checkbox" id="choice">Choice</label>
      <label><input type="checkbox" id="veto">Veto</label>
      <output></output>
      <script>
      const output=document.querySelector('output');
      document.querySelector('#veto').onclick=e=>{e.preventDefault();e.target.dataset.clicked='yes'};
      let clicks=0, doubles=0, edits=0;
      document.querySelector('#city').oninput=()=>{edits++};
      const apply=document.querySelector('button');
      apply.onclick=()=>{clicks++};
      apply.ondblclick=()=>{
        doubles++;
        setTimeout(()=>{output.textContent='Complete '+edits+' '+clicks+' '+doubles;},60);
      };
      </script></main>`);
    const cdp = await context.newCDPSession(page);
    const signal = AbortSignal.timeout(80000);
    const changes = new EventTarget();
    cdp.on('Accessibility.nodesUpdated', () => changes.dispatchEvent(new Event('change')));
    let shiftControl = false;
    let captures = 0;
    const driver = createPageDriver({
      async evidence(operation) {
        expect(operation).toEqual({
          op: 'pageImage',
          kind: 'viewport',
          format: 'png',
          expectedNavigation: 1,
        });
        captures++;
        if (shiftControl)
          await page.evaluate(() => {
            document.querySelector('button')!.style.marginLeft = '20px';
          });
        return {
          navigation: 1,
          url: page.url(),
          width: 800,
          height: 600,
          mediaType: 'image/png',
          data: 'internal',
        };
      },
      changes,
      async read(signal) {
        signal.throwIfAborted();
        return { navigation: 1, url: page.url(), title: await page.title() };
      },
      async send(method, params, signal, navigation) {
        signal.throwIfAborted();
        if (method !== 'Page.enable' && method !== 'Accessibility.enable')
          expect(navigation).toBe(1);
        return cdp.send(method as never, params as never);
      },
    });
    async function request(command: Record<string, Json>) {
      const reply = (await driver.request(
        command,
        AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      )) as {
        success: boolean;
        data: {
          snapshot: string;
          refs: Record<string, { name: string; role: string }>;
          value: unknown;
          waitExpired?: boolean;
        };
      };
      expect(reply.success).toBe(true);
      return reply.data;
    }
    try {
      await request({ action: 'launch' });
      async function find(role: string, name: string) {
        const view = await request({ action: 'snapshot' });
        expect(view.snapshot).not.toContain('Old');
        const matches = Object.entries(view.refs).filter(
          ([, node]) => node.role === role && node.name === name,
        );
        expect(matches).toHaveLength(1);
        return `@${matches[0]![0]}`;
      }
      const city = await find('textbox', 'City');
      const inspect = async (selector: string, property: string) =>
        (await request({ action: 'inspect', selector, property })).value;
      expect(await inspect(city, 'isVisible')).toBe(true);
      expect(await inspect(city, 'getValue')).toEqual({ verified: false });
      expect(await inspect(city, 'getHTML')).toBe('<input>');
      expect(
        (
          await request({
            action: 'inspect',
            selector: city,
            property: 'getAttribute',
            attribute: 'placeholder',
          })
        ).value,
      ).toBe('Where');
      expect(
        (await request({ action: 'locate', attribute: 'data-testid', value: 'destination' })).value,
      ).toEqual([city.slice(1)]);
      const saved = await find('checkbox', 'Saved');
      expect(await inspect(saved, 'isEnabled')).toBe(false);
      expect(await inspect(saved, 'isChecked')).toBe(true);
      await request({ action: 'type', selector: city, value: ' Town' });
      expect(await page.getByLabel('City').inputValue()).toBe('Old Town');
      await expect(inspect(city, 'isVisible')).rejects.toThrow('browser_stale_element');
      const apply = await find('button', 'Apply');
      const image = { action: 'pageImage', kind: 'element', navigation: 1, selector: apply };
      expect((await request(image)).value).toHaveProperty('clip');
      shiftControl = true;
      expect(await request(image).catch((error) => error)).toMatchObject({
        message: 'browser_page_observation_changed',
        dispatched: false,
      });
      await page.evaluate(() => {
        document.querySelector('button')!.style.visibility = 'hidden';
      });
      expect(await request(image).catch((error) => error)).toMatchObject({
        message: 'browser_page_image_blocked',
        dispatched: false,
      });
      expect(captures).toBe(2);
      await page.evaluate(() => {
        document.querySelector('button')!.removeAttribute('style');
      });
      await request({ action: 'dblclick', selector: apply });
      const result = await request({ action: 'wait', text: 'Complete 1 2 1', timeout: 2500 });
      expect(result.waitExpired).toBeUndefined();
      expect(result.snapshot).toContain('Complete 1 2 1');
      expect(await page.locator('output').textContent()).toBe('Complete 1 2 1');
      const visible = await request({
        action: 'waitFor',
        condition: {
          kind: 'element',
          state: 'visible',
          locator: { role: 'button', name: 'Apply' },
        },
        timeout: 1000,
      });
      expect(visible.waitExpired).toBeUndefined();
      await request({ action: 'check', selector: await find('checkbox', 'Choice') });
      expect(await page.getByLabel('Choice').isChecked()).toBe(true);
      expect(
        await request({ action: 'check', selector: await find('checkbox', 'Choice') }),
      ).toHaveProperty('inputDispatched', false);
      await request({ action: 'uncheck', selector: await find('checkbox', 'Choice') });
      expect(await page.getByLabel('Choice').isChecked()).toBe(false);
      await expect(
        request({ action: 'check', selector: await find('checkbox', 'Veto') }),
      ).rejects.toMatchObject({ message: 'browser_action_interrupted', dispatched: true });
      expect(signal.aborted).toBe(false);
      expect(await page.getByLabel('Veto').getAttribute('data-clicked')).toBe('yes');
      expect(await page.getByLabel('Veto').isChecked()).toBe(false);
      await page.setContent(`<main><button aria-label="Submit order" data-testid="submit">Confirm</button>
        <button title="Icon button" aria-label="Download"><svg></svg></button>
        <img alt="Route map"><input aria-label="Name" value="private-marker">
        <select aria-label="Route"><option value="1">Direct</option><option value="2">Scenic</option></select><input type="checkbox" aria-label="Notify">
        <button id="hidden" hidden>Hidden action</button></main>`);
      expect(await inspect(await find('button', 'Submit order'), 'getText')).toBe('Confirm');
      expect(await inspect(await find('button', 'Download'), 'getText')).toBe('');
      await expect(inspect(await find('textbox', 'Name'), 'getText')).rejects.toThrow(
        'browser_property_not_applicable',
      );
      const picture = await find('image', 'Route map');
      expect(
        (await request({ action: 'locate', attribute: 'alt', value: 'Route map' })).value,
      ).toEqual([picture.slice(1)]);
      await expect(request({ action: 'click', selector: picture })).rejects.toThrow(
        'browser_element_not_interactive',
      );
      const hidden = { role: 'button', name: 'Hidden action' };
      const wait = async (state: string, locator: Record<string, Json> = hidden, timeout = 1000) =>
        (
          await request({
            action: 'waitFor',
            condition: { kind: 'element', state, locator },
            timeout,
          })
        ).waitExpired;
      expect(await wait('visible', { kind: 'data-testid', value: 'submit' })).toBeUndefined();
      expect(await wait('visible', { kind: 'text', value: 'Confirm' })).toBeUndefined();
      expect(await wait('hidden')).toBeUndefined();
      expect(await wait('attached')).toBeUndefined();
      expect(await wait('detached', hidden, 50)).toBe(true);
      await page.locator('#hidden').evaluate((el) => el.removeAttribute('hidden'));
      expect(await wait('visible')).toBeUndefined();
      await page.locator('#hidden').evaluate((el) => el.remove());
      expect(await wait('detached')).toBeUndefined();
      expect(await wait('attached', hidden, 50)).toBe(true);
      const field = await find('textbox', 'Name');
      await request({ action: 'fill', selector: field, value: 'ordinary' });
      const current = await find('textbox', 'Name');
      expect(await inspect(current, 'getValue')).toEqual({ matchesLastFill: true });
      await request({ action: 'type', selector: current, value: ' text' });
      const filled = await find('textbox', 'Name');
      expect(await inspect(filled, 'getValue')).toEqual({ matchesLastFill: true });
      const route = await find('combobox', 'Route');
      expect(await inspect(route, 'getValue')).toEqual({ verified: false });
      await request({ action: 'select', selector: route, values: ['Scenic'], by: 'label' });
      await request({ action: 'check', selector: await find('checkbox', 'Notify') });
      expect(await inspect(await find('combobox', 'Route'), 'getValue')).toEqual({
        matchesLastSelection: true,
      });
      expect(await inspect(await find('textbox', 'Name'), 'getValue')).toEqual({
        matchesLastFill: true,
      });
      await page.getByLabel('Name').fill('private-marker');
      const edited = await find('textbox', 'Name');
      expect(await inspect(edited, 'getValue')).toEqual({ matchesLastFill: false });
      await page
        .getByLabel('Name')
        .evaluate((el) => el.setAttribute('autocomplete', 'one-time-code'));
      await expect(inspect(edited, 'getValue')).rejects.toThrow('browser_property_not_applicable');
      await page.getByLabel('Name').evaluate((el) => el.replaceWith(el.cloneNode()));
      expect(await inspect(await find('textbox', 'Name'), 'getValue')).toEqual({ verified: false });
      expect(await inspect(await find('button', 'Submit order'), 'getHTML')).toBe(
        '<button></button>',
      );
      await page.setContent(
        '<a href="https://other.invalid/report">Cross-site</a><a href="javascript:void(0)">Script</a>',
      );
      for (const name of ['Cross-site', 'Script']) {
        const selector = await find('link', name);
        expect(
          (
            await request({
              action: 'inspect',
              selector,
              property: 'getAttribute',
              attribute: 'href',
            })
          ).value,
        ).toBeNull();
      }
    } finally {
      await driver.dispose();
      await cdp.detach();
    }
  } finally {
    await browser.close();
  }
}, 95000);
