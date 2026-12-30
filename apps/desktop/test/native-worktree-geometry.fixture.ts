import assert from 'node:assert/strict';
import type { Locator } from 'playwright';

export async function settingsAnchored(settings: Locator, settingsPopover: Locator) {
  const trigger = await settings.boundingBox();
  const popup = await settingsPopover.boundingBox();
  if (!trigger || !popup) return;
  const width = await settings.page().evaluate(() => document.documentElement.clientWidth);
  const centered = trigger.x + (trigger.width - popup.width) / 2;
  const left = Math.max(16, Math.min(centered, width - popup.width - 16));
  return Math.abs(popup.x - left) <= 1 || undefined;
}

export async function verifyTruncatedBranch(item: Locator, currentBranch: string) {
  assert.equal(await item.getAttribute('title'), currentBranch);
  assert.ok(
    await item.locator('.context-menu-option-name').evaluate((label) => {
      const { whiteSpace, textOverflow, lineHeight } = getComputedStyle(label);
      return (
        whiteSpace === 'nowrap' &&
        textOverflow === 'ellipsis' &&
        label.clientWidth > 0 &&
        label.scrollWidth > label.clientWidth &&
        Math.abs(label.getBoundingClientRect().height - Number.parseFloat(lineHeight)) < 1
      );
    }),
    'the long branch name overflows a single line with an ellipsis',
  );
}
