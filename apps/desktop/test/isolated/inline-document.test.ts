import { expect, test } from 'bun:test';
import { inlineContext, validateInlineChanges } from '@kite-ai/trajectory';
import { excerpt, referenceMode, withDocument } from '../../electron/inline-document';
import { presentationProfile } from '../../electron/pptx-document';
import { EditHistory, type Shape, type SlideState } from '../../electron/pptx-edit';
import { describeItems } from '../../electron/pptx-inline-ai';

const page = { x: 0, y: 0, w: 10000000, h: 5000000 };
function fixture(count = 4) {
  const pages = Array.from({ length: count }, (_, i) => 'slide' + i);
  const history = new EditHistory(pages);
  const source = new Map<string, SlideState>();
  const profile = presentationProfile(
    history,
    page,
    (path) => source.get(path),
    new Set(['slide3']),
  );
  for (const [i, path] of pages.entries()) {
    const title: Shape = {
      id: 'a',
      name: 'internal',
      text: ['主题' + i],
      box: { x: 500000, y: 100000, w: 7000000, h: 400000 },
      sourceFormat: { font: '微软雅黑', size: 36, color: '154F46' },
    };
    const body: Shape = {
      id: 'b',
      text: ['内容' + i],
      box: { x: 500000, y: 3000000, w: 5000000, h: 500000 },
      sourceFormat: { size: 18, color: '223344' },
    };
    const base: SlideState = new Map([
      ['a', title],
      ['b', body],
      ['c', { id: 'c', hidden: true, text: ['hidden material'] }],
    ]);
    source.set(path, base);
    profile.index(path, base);
  }
  const items = [...source.get('slide1')!.values()];
  const ctx = describeItems([items[1]!]);
  const read = (request: string) =>
    profile.enrich(ctx, referenceMode(request), history.pages.indexOf('slide1'), items, 'FFFFFF');
  return { read, source, history, ctx };
}
test('PPT references preserve target scope, limit disclosure by intent and exclude hidden slides and objects', () => {
  const { read } = fixture();
  const direct = read('改成红色');
  expect(direct.document?.palette).toContain('154F46');
  expect(direct.document?.title).toMatchObject({ size: 36, font: '微软雅黑' });
  expect(direct.document?.body?.size).toBe(18);
  expect(direct.document?.targets).toEqual([{ role: 'body', bounds: [5, 60, 50, 10] }]);
  expect(direct.document?.outline).toBeUndefined();
  expect(direct.document?.nearby).toBeUndefined();
  const style = read('和其他标题风格保持一致');
  expect(style.document?.nearby?.[0]?.style?.size).toBe(36);
  expect(JSON.stringify(style)).not.toContain('主题');
  const content = read('润色这段话');
  expect(content.document?.nearby?.[0]?.sample).toBe('主题1');
  expect(content.document?.outline?.map((s) => s.title)).toEqual(['主题0', '主题2']);
  expect(JSON.stringify(content)).not.toMatch(/internal|hidden material|主题3/);
  expect(() => validateInlineChanges(content, [{ id: 'a', text: ['X'] }])).toThrow();
  expect(read('根据前面内容总结').document?.outline).toEqual([
    { page: 1, title: '主题0', summary: '内容0' },
  ]);
  expect(read('参考下一页').document?.outline?.map((s) => s.page)).toEqual([3]);
});
test('document summaries follow edits, removals, undo, redo, page reordering and deletion', () => {
  const { read, source, history } = fixture();
  const base = source.get('slide0')!;
  const previous = () => read('参考上一页').document?.outline?.[0];
  history.apply(
    'slide0',
    base,
    [{ ...base.get('a')!, text: ['最新主题'] }],
    undefined,
    new Set(['b']),
  );
  expect(previous()?.title).toBe('最新主题');
  expect(previous()?.summary).toBeUndefined();
  history.step(false);
  expect(previous()?.summary).toBe('内容0');
  history.step(true);
  expect(previous()?.title).toBe('最新主题');
  history.reorder(['slide2', 'slide1'], 'slide1', 'slide1');
  expect(previous()?.title).toBe('主题2');
  expect(read('摘要').document?.pages).toBe(2);
});
test('repeated labels inform prose without exposing link targets or affecting direct edits', () => {
  const { history, source, read } = fixture();
  for (const path of ['slide0', 'slide2']) {
    const original = source.get(path)!;
    history.apply(path, original, [{ ...original.get('b')!, text: ['首购转化率：30%'] }]);
  }
  expect(read('润色').document?.terms).toContain('首购转化率');
  expect(read('加粗').document?.terms).toBeUndefined();
  expect(excerpt('链接 https://example.org/private', 100)).toBe('');
  expect(excerpt('C:\\private\\file.txt', 100)).toBe('');
});
test('reference budget never displaces the original selection or accepts writable reference fields', () => {
  const { read, ctx } = fixture(1000);
  const overview = read('总结全文').document!.outline!;
  expect(overview[0]?.page).toBe(1);
  expect(overview.at(-1)?.page).toBe(1000);
  for (const [intent, limit] of [
    ['加粗', 520],
    ['润色', 2200],
    ['总结全文', 4000],
  ] as const) {
    const result = read(intent);
    expect(result.document).toBeDefined();
    expect(JSON.stringify(result.document).length).toBeLessThanOrEqual(limit);
    expect(inlineContext.safeParse(result).success).toBe(true);
    expect(result.items).toBe(ctx.items);
  }
  const big = inlineContext.parse({
    items: [{ id: 'a', kind: 'text', text: Array(4).fill('x'.repeat(7978)) }],
    previous: [],
  });
  expect(withDocument(big, { page: 1, pages: 2, palette: ['FFFFFF'] }, 'content')).toBe(big);
  expect(
    inlineContext.safeParse({
      ...ctx,
      document: { page: 1, pages: 1, palette: [], nearby: [{ id: 'a', role: 'title' }] },
    }).success,
  ).toBe(false);
});
