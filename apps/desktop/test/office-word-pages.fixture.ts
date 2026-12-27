import assert from 'node:assert/strict';
import type { WebFrameMain } from 'electron';

type Point = { x: number; y: number };

/** Use the actual rendered pages, including the footnote and a split source paragraph. */
export async function verifyWordPages(
  frame: WebFrameMain,
  click: (point: Point, count?: number) => Promise<void>,
  selection: () => Promise<unknown>,
  zoom: (value: number | 'fit') => Promise<unknown>,
) {
  const read = <T = unknown>(code: string) => frame.executeJavaScript(code) as Promise<T>;
  const checkPage = async (number: number) => {
    await read(
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    );
    assert.deepEqual(
      await read(`(() => {
        const pages = [...document.querySelectorAll('.page-wrapper > .page')];
        const rail = [...document.querySelectorAll('.kite-word-page-button')];
        return [
          rail.findIndex(b => b.getAttribute('aria-current') === 'true') + 1,
          pages.findIndex(p => {
            const rect = p.getBoundingClientRect();
            return rect.top <= innerHeight / 2 && rect.bottom >= innerHeight / 2;
          }) + 1,
        ];
      })()`),
      [number, number],
    );
  };
  await checkPage(1);
  const titles = ['Second', 'Third', 'Fourth', 'Fifth'];
  assert.deepEqual(
    await read(
      `[...document.querySelectorAll('.page-wrapper > .page > .page-body')].slice(0, 5).map(p => p.textContent)`,
    ),
    ['AB1CDRead only preview', ...titles],
  );
  assert.deepEqual(
    await read(`[...document.querySelectorAll('.kite-word-page-button')].slice(1, 5).map(b =>
      b.querySelector('.kite-word-visual')?.textContent)`),
    titles,
  );
  assert.deepEqual(
    await read(`[...document.querySelectorAll('[data-path="/body/p[3]"]')].map(e =>
      Number(e.dataset.kiteWordOffset ?? 0))`),
    [0, 6, 11],
  );
  // Only the first fragment of each source item may advance the list counter.
  assert.deepEqual(
    await read(`[...document.querySelectorAll('.page-body [data-path="/body/p[3]"], .page-body [data-path="/body/p[4]"]')].map(p => {
      const css = getComputedStyle(p, '::before');
      return [css.counterIncrement !== 'none', css.content !== 'none'];
    })`),
    [
      [true, true],
      [false, false],
      [false, false],
      [true, true],
    ],
  );
  const tail = await read<{ fits: boolean; lines: string[] }[]>(
    `[...document.querySelectorAll('.page-wrapper > .page')].slice(5).map(p => ({
      fits: p.offsetHeight <= parseFloat(getComputedStyle(p).minHeight) + 1,
      lines: [...p.querySelectorAll('.page-body > p')].map(line => line.textContent),
    }))`,
  );
  assert.ok(tail.length > 1 && tail.every((p) => p.fits && p.lines.length > 0));
  assert.deepEqual(
    tail.flatMap((p) => p.lines),
    Array.from({ length: 60 }, (_, i) => `Line ${i + 1}`),
  );
  for (const number of [3, 5, 2]) {
    const point = await read<Point>(`(() => {
      const button = document.querySelectorAll('.kite-word-page-button')[${number - 1}];
      const rect = button.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    await click(point);
    await checkPage(number);
    if (number === 3) {
      const word = await read<Point>(`(() => {
        const paragraph = document.querySelectorAll('[data-path="/body/p[3]"]')[1];
        const range = document.createRange();
        range.selectNodeContents(paragraph);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      await click(word);
      await click(word, 2);
      assert.deepEqual(await selection(), {
        kind: 'word',
        start: { path: '/body/p[3]', offset: 6 },
        end: { path: '/body/p[3]', offset: 11 },
        text: 'Third',
      });
      for (const value of [1.25, 'fit'] as const) {
        await zoom(value);
        await checkPage(number);
      }
    }
  }
  await read("document.querySelectorAll('.page-wrapper')[3].scrollIntoView()");
  await checkPage(4);
}
