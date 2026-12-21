import { expect } from 'bun:test';
import type { ToolResult } from '../../../src/extensions';
import { fixture, obj, realTest } from './execute.fixture';

realTest(
  'a proven unsent stale element permits a fresh read and chosen input in the next cell',
  async () => {
    const f = await fixture([async () => null, async () => null], {
      realCodes: [
        'var page = await browser.open("https://example.test/"); var old = await page.snapshot(); await page.fill(old.elements[0].ref, "not applied")',
        'var fresh = await page.snapshot(); await page.fill(fresh.elements[0].ref, "Ada"); var checked = await page.snapshot(); checked.snapshot',
      ],
      staleFillOnce: true,
      scripted: true,
      sharedPage: true,
    });
    try {
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual(['failed', 'succeeded']);
      const firstResult = batches[0]!.result as unknown as ToolResult;
      expect(JSON.parse(firstResult.content)).toMatchObject({
        error: 'browser_stale_element',
        actionExecuted: false,
        recoverable: true,
        replayAllowed: false,
      });
      expect(obj((batches[1]!.result as unknown as ToolResult).details!).value).toContain('Ada');
      expect(
        f.native
          .filter((command) => obj(command).action === 'fill')
          .map((command) => obj(command).value),
      ).toEqual(['not applied', 'Ada']);
      expect(f.mainPage.value).toBe('Ada');
    } finally {
      await f.close();
    }
  },
);

realTest(
  'a failed read after confirmed input allows another observation without repeating the input',
  async () => {
    const f = await fixture([async () => null, async () => null], {
      realCodes: [
        'var page = await browser.open("https://example.test/"); var old = await page.snapshot(); await page.fill(old.elements[0].ref, "Ada"); await page.snapshot()',
        'var fresh = await page.snapshot(); fresh.snapshot',
      ],
      staleSnapshotAfterFill: true,
      scripted: true,
      sharedPage: true,
    });
    try {
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual(['failed', 'succeeded']);
      const firstResult = batches[0]!.result as unknown as ToolResult;
      expect(JSON.parse(firstResult.content)).toMatchObject({
        error: 'browser_page_observation_changed',
        actionExecuted: true,
        recoverable: true,
        replayAllowed: false,
      });
      expect(obj((batches[1]!.result as unknown as ToolResult).details!).value).toContain('Ada');
      expect(
        f.native
          .filter((command) => obj(command).action === 'fill')
          .map((command) => obj(command).value),
      ).toEqual(['Ada']);
    } finally {
      await f.close();
    }
  },
);
realTest(
  'a failed automatic final verification after confirmed input allows another observation without repeating the input',
  async () => {
    const f = await fixture([async () => null, async () => null], {
      realCodes: [
        'var page = await browser.open("https://example.test/"); var old = await page.snapshot(); await page.fill(old.elements[0].ref, "Ada"); return "filled"',
        'const tabs = await browser.tabs.list(); const page = await browser.tabs.select(tabs[0].id); const fresh = await page.snapshot(); return fresh.snapshot',
      ],
      staleSnapshotAfterFill: true,
      scripted: true,
      sharedPage: true,
    });
    try {
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual(['failed', 'succeeded']);
      const firstResult = batches[0]!.result as unknown as ToolResult;
      expect(JSON.parse(firstResult.content)).toMatchObject({
        error: 'browser_page_observation_changed',
        actionExecuted: true,
        recoverable: true,
        replayAllowed: false,
      });
      expect(obj((batches[1]!.result as unknown as ToolResult).details!).value).toContain('Ada');
      expect(
        f.native
          .filter((command) => obj(command).action === 'fill')
          .map((command) => obj(command).value),
      ).toEqual(['Ada']);
    } finally {
      await f.close();
    }
  },
);
