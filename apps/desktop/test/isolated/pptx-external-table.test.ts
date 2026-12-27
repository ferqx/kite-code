import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { openDeck } from '../../electron/pptx-edit';

test('external PowerPoint tables retain native styles and grid proportions; merged tables stay read-only', async () => {
  const dom = new JSDOM();
  const previous = { DOMParser: globalThis.DOMParser, XMLSerializer: globalThis.XMLSerializer };
  Object.assign(globalThis, {
    DOMParser: dom.window.DOMParser,
    XMLSerializer: dom.window.XMLSerializer,
  });
  try {
    const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
    const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
    const cell = (text: string) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r>
      <a:rPr b="1"/><a:t>${text}</a:t></a:r></a:p></a:txBody><a:tcPr marL="70000"/></a:tc>`;
    const frame = `<p:graphicFrame>
      <p:nvGraphicFramePr><p:cNvPr id="3" name="Budget"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="300000"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
        <a:tbl><a:tblPr firstRow="1"/><a:tblGrid><a:gridCol w="300000"/><a:gridCol w="700000"/></a:tblGrid>
        <a:tr h="300000">${cell('A')}${cell('B')}</a:tr></a:tbl>
      </a:graphicData></a:graphic>
    </p:graphicFrame>`;
    const merged = frame.replace('id="3"', 'id="4"').replace('<a:tc>', '<a:tc gridSpan="2">');
    const zip = new JSZip();
    const part = 'ppt/slides/slide1.xml';
    zip.file('[Content_Types].xml', '<Types/>');
    zip.file(
      part,
      `<p:sld xmlns:a="${a}" xmlns:p="${p}"><p:cSld><p:spTree>${frame}${merged}</p:spTree></p:cSld></p:sld>`,
    );
    const deck = await openDeck(await zip.generateAsync({ type: 'arraybuffer' }));
    const shapes = await deck.load(part);
    expect(shapes.has('4')).toBe(false);
    const shape = shapes.get('3')!;
    expect(shape.data).toEqual({ kind: 'table', externalTable: true, rows: [['A', 'B']] });
    const update = (rows: string[][]) =>
      new Map([
        [
          '3',
          {
            ...shape,
            box: { ...shape.box!, w: 2000000 },
            data: { ...shape.data!, rows },
          },
        ],
      ]);
    expect(() => deck.xml(part, update([['A']]))).toThrow();
    const saved = await deck.save(new Map([[part, update([['A', '1 < 2']])]]), [part], [part]);
    const xml = await (await JSZip.loadAsync(saved)).file(part)!.async('string');
    expect(xml).toContain('<a:rPr b="1"/><a:t>1 &lt; 2</a:t>');
    expect(xml).toContain('<a:tcPr marL="70000"/>');
    expect(xml).toContain('<a:gridCol w="600000"/><a:gridCol w="1400000"/>');
    expect(xml).toContain('gridSpan="2"');
    expect(xml).not.toContain('urn:kite:');
    const reopened = await (await openDeck(saved)).load(part);
    expect(reopened.get('3')?.data?.rows).toEqual([['A', '1 < 2']]);
  } finally {
    Object.assign(globalThis, previous);
    dom.window.close();
  }
});
