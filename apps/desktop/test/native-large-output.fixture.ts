import { strict as assert } from 'node:assert';
import type { Page } from 'playwright';

export const outputPrefix = 'NATIVE STREAM START';
export const outputTail = 'MODEL OUTPUT COMPLETE TAIL';
const blockLength = 65536;
const blocks = 288;

export function largeOutputBody() {
  const block = `${'x'.repeat(blockLength)}\n\n`;
  return `${block.repeat(blocks)}\n\n${outputTail}`;
}

// Chromium omits offscreen content-visibility:auto paragraphs from innerText.
// Check the mounted answer, including every deferred paragraph, without scrolling.
export async function assertCompleteOutput(page: Page) {
  const complete = await page.locator('main article.message.assistant .typeset-chat').evaluateAll(
    (replies, { prefix, tail, size }) => {
      const matches = replies.filter((reply) => reply.textContent?.includes(tail));
      const reply = matches[0];
      if (matches.length !== 1 || !(reply instanceof HTMLElement)) return false;
      const visible = (node: Element) => node.checkVisibility({ visibilityProperty: true });
      if (!visible(reply) || ![...reply.children].every(visible)) return false;
      const text = reply.textContent?.replaceAll('\n', '');
      return text === prefix + 'x'.repeat(size) + tail;
    },
    { prefix: outputPrefix, tail: outputTail, size: blockLength * blocks },
  );
  assert.ok(complete, 'the full original response is visible between its two markers');
}
