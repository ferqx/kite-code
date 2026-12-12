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

/** Large output may render both markers and the body in a single text node. */
export async function assertCompleteOutput(page: Page) {
  const complete = await page.locator('main').evaluate(
    (element, { prefix, tail, size }) => {
      if (!(element instanceof HTMLElement)) return false;
      const text = element.innerText;
      const first = text.indexOf(prefix);
      const last = text.indexOf(tail, first);
      return (
        first >= 0 &&
        last > first &&
        text.slice(first + prefix.length, last).replaceAll('\n', '') === 'x'.repeat(size)
      );
    },
    { prefix: outputPrefix, tail: outputTail, size: blockLength * blocks },
  );
  assert.ok(complete, 'the full original response is visible between its two markers');
}
