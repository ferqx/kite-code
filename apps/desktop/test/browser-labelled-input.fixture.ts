import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { operateElement } from '../../service/src/browser-script/inputs';

const { chromium } = createRequire(process.argv[2]!)('playwright') as typeof import('playwright');

async function run() {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    chromiumSandbox: true,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.setContent(`
      <style>
        input {opacity:0;position:fixed;width:0}
        label {display:inline-block;padding:20px; margin:4px;border:1px solid}
        #covered {position:relative;display:inline-block}
        #overlay {position:absolute;inset:0;background:white;z-index:2}
      </style>
      <input type=radio id=good name=choice><label for=good>24</label>
      <input type=radio id=disabled disabled><label for=disabled>Disabled</label>
      <input type=radio id=ambiguous><label for=ambiguous>A</label><label for=ambiguous>B</label>
      <span id=covered><input type=radio id=hidden><label for=hidden>Covered</label><span id=overlay></span></span>
      <input type=radio id=other><label for=other style="padding:0"><button style="padding:20px">Other action</button></label>
      <input type=checkbox id=check><label for=check>Check</label>
    `);
    const cdp = await page.context().newCDPSession(page);
    const inputs: unknown[] = [];
    const send = async (method: string, params: Record<string, unknown>) => {
      if (method.startsWith('Input.')) inputs.push(params);
      return cdp.send(method as never, params as never);
    };
    const root = await cdp.send('DOM.getDocument');
    async function node(selector: string, role = 'radio') {
      const { nodeId } = await cdp.send('DOM.querySelector', {
        nodeId: root.root.nodeId,
        selector,
      });
      const info = await cdp.send('DOM.describeNode', { nodeId });
      return {
        backendNodeId: info.node.backendNodeId,
        name: selector,
        role,
        navigation: 1,
        disabled: false,
        checked: false,
      };
    }
    assert.deepEqual(await operateElement(send, await node('#good'), { action: 'click' }), {
      sent: true,
    });
    assert.equal(await page.locator('#good').isChecked(), true);
    assert.equal(inputs.length, 2);
    for (const selector of ['#disabled', '#ambiguous', '#hidden', '#other']) {
      const target = await node(selector);
      await assert.rejects(operateElement(send, target, { action: 'click' }), {
        message: 'browser_element_unavailable',
        dispatched: false,
      });
      assert.equal(await page.locator(selector).isChecked(), false);
      assert.equal(inputs.length, 2);
    }
    assert.deepEqual(
      await operateElement(send, await node('#check', 'checkbox'), { action: 'check' }),
      { sent: true },
    );
    assert.equal(await page.locator('#check').isChecked(), true);
    assert.equal(inputs.length, 4);
  } finally {
    await browser.close();
  }
}
await run();
