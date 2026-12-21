import { expect } from 'bun:test';
import type { ToolResult } from '../../../src/extensions';
import { fixture, obj, realTest } from './execute.fixture';

realTest(
  'an unchanged link observation is returned in the model receipt even if generated code omitted the click return',
  async () => {
    const f = await fixture([async () => null], {
      scripted: true,
      sharedPage: true,
      linkClickReceipt: true,
      realCodes: [
        'var page=await browser.open("https://example.test/"); var view=await page.snapshot(); await page.click(view.elements[0].ref); var after=await page.snapshot(); ({url:after.url})',
      ],
    });
    try {
      const rows = await f.store.listExecutions('session');
      const batch = rows.find((row) => row.definitionId === 'browser.execute')!;
      expect(batch.status).toBe('succeeded');
      const receipt = JSON.parse((batch.result as unknown as ToolResult).content);
      expect(receipt).toMatchObject({
        value: { url: 'https://example.test/' },
        confirmedInputs: ['click'],
        lastLinkNavigation: {
          status: 'unchanged',
          destination: 'https://example.test/article',
          observedUrl: 'https://example.test/',
        },
      });
      expect(f.native.filter((command) => obj(command).action === 'click')).toHaveLength(1);
      expect(f.native.filter((command) => obj(command).action === 'navigate')).toHaveLength(1);
    } finally {
      await f.close();
    }
  },
);
