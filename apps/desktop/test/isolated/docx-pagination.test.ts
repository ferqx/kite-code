import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import {
  normalizeWordPages,
  splitOverflowingPage,
  type WordBlock,
} from '../../electron/docx-pagination';

const page = { type: 'break', break: 'page' };
const saved = { type: 'break', break: 'lastRenderedPageBreak' };
const text = (text: string) => ({ type: 'text', text });
const run = (...children: WordBlock[]) => ({ type: 'run', children });
const paragraph = (...children: WordBlock[]) => ({ type: 'paragraph', children });
const documentBody = (...children: WordBlock[]) => ({ type: 'document', children });

// The renderer expects at most one break, alone in the last run of a paragraph.
function boundaries(body: WordBlock) {
  return body.children?.flatMap((block, index) =>
    block.children?.at(-1)?.children?.at(-1)?.break === 'page' ? [index] : [],
  );
}

test('Word splits repeated breaks in a formatted hyperlink and keeps the original source marker', () => {
  const cssStyle = { '--kite-word-source': '2' };
  const link = {
    type: 'hyperlink',
    children: [run(text('a'), saved, text('b'), page), run(text('c'))],
  };
  const body = documentBody({ ...paragraph(link), cssStyle });
  normalizeWordPages(body);
  expect(boundaries(body)).toEqual([0, 1]);
  expect(body.children).toEqual(
    ['a', 'b', 'c'].map((part, index) => ({
      ...paragraph(
        { type: 'hyperlink', children: [run(text(part))] },
        ...(index < 2 ? [run(page)] : []),
      ),
      cssStyle,
      ...(index > 0 && { className: 'kite-word-continuation' }),
    })),
  );
});

test('Word merges saved boundary hints but keeps deliberate blank pages and inline line breaks', () => {
  const line = { type: 'break', break: 'textWrapping' };
  const body = documentBody(paragraph(run(saved, text('a'), line, text('b'), page, saved, page)), {
    ...paragraph(run(saved, text('c'), saved)),
    pageBreakBefore: true,
  });
  normalizeWordPages(body);
  expect(boundaries(body)).toEqual([0, 1]);
  expect(body.children).toHaveLength(3);
  expect(body.children[0]?.children?.[0]).toEqual(run(text('a'), line, text('b')));
  expect(body.children[2]).toEqual(paragraph(run(text('c'))));
});

test('Word carries bookmarks and empty runs across coincident breaks without adding pages', () => {
  const start = { type: 'bookmarkStart', name: '_Toc123' };
  const end = { type: 'bookmarkEnd' };
  for (const manual of [false, true]) {
    const heading = {
      ...paragraph(start, run(text('')), run(saved, text('Title'), saved), end),
      pageBreakBefore: !manual,
      className: 'heading',
    };
    const body = documentBody(
      paragraph(run(text('A'))),
      ...(manual ? [paragraph(run(page))] : []),
      heading,
    );
    normalizeWordPages(body);
    expect(boundaries(body)).toEqual([0]);
    expect(body.children).toHaveLength(2);
    expect(body.children[1]).toEqual({
      ...paragraph(start, run(text('')), run(text('Title')), end),
      className: 'heading',
    });
  }
});

test('Word resolves paragraph styles and breaks after a table without altering the table', () => {
  const heading = { ...paragraph(run(text('Title'))), styleName: 'Heading' };
  const table = { type: 'table', children: [{ type: 'row' }] };
  const body = documentBody(heading, { ...heading, pageBreakBefore: false }, table, heading);
  normalizeWordPages(body, [
    { id: 'Heading', basedOn: 'Base' },
    { id: 'Base', paragraphProps: { pageBreakBefore: true } },
  ]);
  expect(boundaries(body)).toEqual([3]);
  expect(body.children[2]).toBe(table);
  expect(body.children[3]?.cssStyle?.display).toBe('none');
});

test('Word respects continuous and next-page sections of the same size', () => {
  const body = {
    ...documentBody(
      { ...paragraph(run(text('a'))), sectionProps: {} },
      { ...paragraph(run(text('b'))), sectionProps: { type: 'continuous' } },
      paragraph(run(text('c'))),
    ),
    props: { type: 'nextPage' },
  };
  normalizeWordPages(body);
  expect(boundaries(body)).toEqual([1]);
});

test('Word overflow moves whole blocks in source order before the following explicit page', () => {
  const dom = new JSDOM(
    `<div><section style="min-height:100px;padding:10px"><article class="page-body" style="column-count:auto"><p>A</p><table><tbody><tr><td>B</td></tr></tbody></table><p>C</p><p>D</p><p>E</p></article></section></div><div>F</div>`,
  );
  try {
    const { document } = dom.window;
    const wrapper = document.querySelector('div')!;
    const surface = document.querySelector('section')!;
    const blocks = Array.from(document.querySelector('article')!.children);
    Object.defineProperty(surface, 'offsetHeight', { value: 220 });
    blocks.forEach((block, index) => {
      block.getBoundingClientRect = () => new dom.window.DOMRect(0, 40 * index, 100, 40);
    });
    const wrappers = splitOverflowingPage(wrapper);
    expect(wrappers).toHaveLength(3);
    expect(Array.from(document.body.children, (entry) => entry.textContent)).toEqual([
      'AB',
      'CD',
      'E',
      'F',
    ]);
    const moved = Array.from(document.querySelectorAll('article > *'));
    expect(moved.every((node, index) => node === blocks[index])).toBe(true);
  } finally {
    dom.window.close();
  }
});

test('Word accounts for both edge margins without counting collapsed gaps twice', () => {
  const dom = new JSDOM(
    '<div><section style="min-height:100px;padding:10px"><article class="page-body" style="column-count:auto"><p>A</p><p>B</p><p>C</p><p>D</p><p>E</p></article></section></div>',
  );
  try {
    const wrapper = dom.window.document.querySelector('div')!;
    const surface = wrapper.querySelector('section')!;
    Object.defineProperty(surface, 'offsetHeight', { value: 220 });
    // Each 24px paragraph has 10px margins. Two fit with their shared 10px gap,
    // while three would need 112px. With 12px margins even two need 84px.
    const blocks = wrapper.querySelectorAll('p');
    for (const [i, block] of blocks.entries()) {
      const margin = i < 2 ? 10 : 12;
      block.style.margin = margin + 'px 0';
      block.getBoundingClientRect = () =>
        new dom.window.DOMRect(0, [10, 44, 80, 116, 152][i]!, 100, 24);
    }
    expect(splitOverflowingPage(wrapper).map((part) => part.textContent)).toEqual([
      'AB',
      'C',
      'D',
      'E',
    ]);
  } finally {
    dom.window.close();
  }
});
