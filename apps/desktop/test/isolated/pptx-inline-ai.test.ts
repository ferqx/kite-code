import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { EditHistory, openDeck, type Shape } from '../../electron/pptx-edit';
import { describeItems, patchItems } from '../../electron/pptx-inline-ai';

const page = { x: 0, y: 0, w: 12000000, h: 6000000 };
test('unsaved charts accept visual changes without replacing data or other options', () => {
  const rows = Array.from({ length: 32 }, (_, i) => ['Item ' + i, String(i)]);
  const chart: Shape = {
    id: '42',
    text: [],
    box: page,
    data: { kind: 'bar', rows, options: { labels: true, grid: false } },
  };
  const context = describeItems([chart]);
  expect(context.items[0]?.options).toEqual({ labels: true, grid: false });
  const [changed] = patchItems([chart], page, [
    { id: '42', options: { palette: ['154F46', 'F4AC47'], grid: true, legend: true } },
  ]);
  expect(changed?.data?.rows).toBe(rows);
  expect(changed?.data?.options).toEqual({
    labels: true,
    grid: true,
    legend: true,
    palette: ['154F46', 'F4AC47'],
  });
  expect(chart.data?.options?.grid).toBe(false);
  expect(() => patchItems([chart], page, [{ id: '42', options: { palette: ['red'] } }])).toThrow();
  const table: Shape = { ...chart, data: { kind: 'table', rows: [['A', '1']] } };
  expect(() => patchItems([table], page, [{ id: '42', options: { grid: true } }])).toThrow();
  const histogram: Shape = {
    ...chart,
    data: { kind: 'histogram', rows: Array.from({ length: 500 }, (_, i) => [String(i)]) },
  };
  expect(
    patchItems([histogram], page, [{ id: '42', options: { labels: false } }])[0]?.data?.rows,
  ).toHaveLength(500);
});
const title: Shape = {
  id: '5',
  text: ['原始', '标题'],
  name: 'private-name',
  box: { x: 10, y: 20, w: 2000000, h: 500000 },
  rich: [
    { source: 0, style: { bold: true } },
    { source: 1, style: { color: 'FFFFFF' } },
  ],
};
const stops = [
  { position: 0, color: 'AAEEFF', opacity: 100 },
  { position: 45, color: '77BBEE', opacity: 75 },
  { position: 100, color: 'FFFFFF', opacity: 90 },
];
const textGradient = { angle: 30, stops };
const fillGradient = { angle: 'radial' as const, stops };
const textOutline = { color: '123ABC', width: 1.5, opacity: 80 };
const textGlow = { color: 'FFAA88', width: 4, opacity: 40 };
test('many advanced fills cannot crowd out the editable selection', () => {
  const paint = {
    angle: 90,
    stops: Array.from({ length: 8 }, (_, i) => ({
      position: i * 14,
      color: 'FF0000',
      opacity: 50,
    })),
  };
  const items = Array.from({ length: 64 }, (_, i) => ({
    ...title,
    id: String(i),
    format: { textGradient: paint, fillGradient: paint },
  }));
  expect(describeItems(items).items).toHaveLength(64);
  expect(
    patchItems(items, page, [{ id: '63', format: { size: 24 } }])[0]?.format?.textGradient,
  ).toEqual(paint);
});
test('gradient and solid colors replace each other, keeping unrelated rich text styles', () => {
  const [changed] = patchItems([title], page, [
    { id: '5', format: { textGradient, fillGradient } },
  ]);
  expect(changed?.rich?.map((r) => r.style)).toEqual([{ bold: true }, {}]);
  expect(describeItems([changed!]).items[0]?.format?.textGradient).toEqual(textGradient);
  const [solid] = patchItems([changed!], page, [
    { id: '5', format: { color: 'FFFFAA', fill: 'DDDDDD' } },
  ]);
  expect(solid?.format).toEqual({ color: 'FFFFAA', fill: 'DDDDDD' });
  for (const invalid of [
    [],
    stops.slice().reverse(),
    [...stops, { position: 150, color: 'FFFFFF' }],
    [
      { position: 0, color: 'FFFFFF' },
      { position: 100, color: 'bad' },
    ],
  ]) {
    expect(() =>
      patchItems([title], page, [
        { id: '5', format: { textGradient: { angle: 10, stops: invalid } } },
      ]),
    ).toThrow();
  }
  expect(() =>
    patchItems([title], page, [{ id: '5', format: { color: 'FFFFFF', textGradient } }]),
  ).toThrow();
});
test('native gradient runs and shape fill survive PPTX save, reopen, undo and solid replacement', async () => {
  const { window } = new JSDOM();
  const backup = { DOMParser: globalThis.DOMParser, XMLSerializer: globalThis.XMLSerializer };
  Object.assign(globalThis, { DOMParser: window.DOMParser, XMLSerializer: window.XMLSerializer });
  try {
    const part = 'ppt/slides/slide1.xml';
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types/>');
    zip.file(
      part,
      `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="5" name="title"/></p:nvSpPr><p:spPr><a:noFill/><a:ln/></p:spPr><p:txBody><a:p><a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="123456"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>标题</a:t></a:r><a:r><a:t>第二段</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    );
    const deck = await openDeck(await zip.generateAsync({ type: 'arraybuffer' }));
    const base = await deck.load(part);
    const history = new EditHistory([part]);
    history.apply(
      part,
      base,
      patchItems([...base.values()], page, [
        { id: '5', format: { textGradient, fillGradient, textGlow, textOutline } },
      ]),
    );
    const bytes = await deck.save(history.state, [part], [part]);
    const xml = await (await JSZip.loadAsync(bytes)).file(part)!.async('string');
    expect(xml.match(/<a:gradFill/g)).toHaveLength(3);
    expect(xml).not.toContain('123456');
    expect(xml.match(/<a:solidFill/g)).toHaveLength(2);
    expect(xml).toContain('rad="50800"');
    expect(xml).toContain('ang="1800000"');
    expect(xml).toContain('val="75000"');
    expect(xml).toContain('typeface="Arial"');
    history.step(false);
    expect(history.dirty).toBe(false);
    const next = await openDeck(bytes);
    const restored = await next.load(part);
    expect(restored.get('5')?.sourceFormat).toMatchObject({
      textGradient,
      fillGradient,
      textGlow,
      textOutline,
      bold: true,
    });
    const solid = new EditHistory([part]);
    solid.apply(
      part,
      restored,
      patchItems([...restored.values()], page, [
        {
          id: '5',
          format: {
            color: 'FF0000',
            fill: '000000',
            textGlow: { ...textGlow, width: 0 },
            textOutline: { ...textOutline, width: 0 },
          },
        },
      ]),
    );
    expect(next.xml(part, solid.state.get(part)!)).not.toContain('gradFill');
    expect(next.xml(part, solid.state.get(part)!)).not.toContain('a:glow');
  } finally {
    Object.assign(globalThis, backup);
    window.close();
  }
});
test('PPT inline editing limits context to the selection and keeps unrelated formatting through undo', () => {
  const context = describeItems([title]);
  expect(context.previous).toEqual([]);
  expect(JSON.stringify(context)).not.toContain('private-name');
  const [edit] = patchItems([title], page, [
    { id: '5', text: ['简短', '标题'], format: { color: 'FFAA00', size: 34 }, move: 'center' },
  ]);
  expect(edit?.rich).toEqual([
    { source: 0, style: { bold: true } },
    { source: 1, style: {} },
  ]);
  expect(edit?.box?.x).toBe(5000000);
  expect(edit?.format?.size).toBe(34);
  const history = new EditHistory(['slide']);
  const base = new Map([[title.id, title]]);
  history.apply('slide', base, [edit!]);
  expect(history.state.get('slide')?.get('5')?.text).toEqual(['简短', '标题']);
  history.step(false);
  expect(history.dirty).toBe(false);
  expect(title.text).toEqual(['原始', '标题']);
});
test('PPT inline edits reject unknown targets, run loss, invalid formatting and duplicate edits', () => {
  for (const changes of [
    [{ id: '6' }],
    [{ id: '5', text: ['lost'] }],
    [{ id: '5', format: { color: 'red' } }],
    [{ id: '5' }, { id: '5' }],
    [{ id: '5', rows: [['bad']] }],
  ]) {
    expect(() => patchItems([title], page, changes)).toThrow();
  }
});
