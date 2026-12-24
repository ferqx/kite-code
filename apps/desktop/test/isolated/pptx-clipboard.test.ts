import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { EditHistory, emu, openDeck } from '../../electron/pptx-edit';
import { slideRels } from '../../electron/pptx-parts';
import { pasteShapes } from '../../electron/pptx-transform';

test('multi-object paste freezes edits, remaps native image relationships and retains rich text after reopening', async () => {
  const dom = new JSDOM();
  const previous = { DOMParser: globalThis.DOMParser, XMLSerializer: globalThis.XMLSerializer };
  Object.assign(globalThis, {
    DOMParser: dom.window.DOMParser,
    XMLSerializer: dom.window.XMLSerializer,
  });
  try {
    const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
    const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
    const slide = (content: string) =>
      `<p:sld xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${r}"><p:cSld><p:spTree>${content}</p:spTree></p:cSld></p:sld>`;
    const props =
      '<p:spPr><a:xfrm rot="1500000"><a:off x="300000" y="600000"/><a:ext cx="900000" cy="700000"/></a:xfrm></p:spPr>';
    const text = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Text"/></p:nvSpPr>${props}<p:txBody><a:p><a:r><a:rPr b="1" sz="2600"/><a:t>Title</a:t></a:r><a:r><a:t>second</a:t></a:r></a:p></p:txBody></p:sp>`;
    const picture = `<p:pic><p:nvPicPr><p:cNvPr id="3" name="Photo"/></p:nvPicPr><p:blipFill><a:blip r:embed="rId1"/></p:blipFill>${props.replace('300000', '700000')}</p:pic>`;
    const rel = (name: string) =>
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${r}/image" Target="../media/${name}.png"/></Relationships>`;
    const zip = new JSZip(),
      from = 'ppt/slides/slide1.xml',
      to = 'ppt/slides/slide2.xml';
    zip.file('[Content_Types].xml', '<Types/>');
    zip.file(from, slide(text + picture));
    zip.file(to, slide(text + text.replace('id="2"', 'id="4"')));
    zip.file(slideRels(from), rel('original'));
    zip.file(slideRels(to), rel('other'));
    zip.file('ppt/media/original.png', new Uint8Array([1, 2, 3]));
    const deck = await openDeck(
      await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' }),
    );
    const src = await deck.load(from),
      base = await deck.load(to);
    const history = new EditHistory([from, to]);
    const title = { ...src.get('2')!, text: ['Updated', 'second'], format: { color: '3490AB' } };
    const copied = deck.copyShapes(from, [src.get('3')!, title], rel('original'));
    title.text[0] = 'Changed after copying';
    for (const delta of [0, 12 * emu]) {
      const ids = deck.nextIds(to, history.state.get(to) ?? new Map(), 2);
      const items = pasteShapes(
        copied,
        { x: 0, y: 0, w: 6000000, h: 3200000 },
        ids,
        2 + delta,
        delta,
      );
      history.apply(to, base, items);
    }
    const bytes = await deck.save(history.state, [from, to], [from, to]);
    const saved = await JSZip.loadAsync(bytes, { checkCRC32: true });
    const dest = await (await openDeck(bytes)).load(to);
    expect(dest.size).toBe(6);
    for (const item of [...dest.values()].slice(2).filter((s) => !s.picture)) {
      expect(item.angle).toBe(25);
      expect(item.text).toEqual(['Updated', 'second']);
      expect(item.sourceFormat).toMatchObject({ color: '3490AB', bold: true, size: 26 });
    }
    const xml = await saved.file(to)!.async('string');
    const refs = await saved.file(slideRels(to))!.async('string');
    const id = xml.match(/embed="([^"]+)"/)?.[1];
    expect(id).toBeTruthy();
    expect(id).not.toBe('rId1');
    expect(refs).toContain('Id="' + id + '"');
    expect(refs.match(/original.png/g)).toHaveLength(1);
    expect(refs).toContain('other.png');
    expect(await saved.file(from)!.async('string')).toBe(slide(text + picture));
  } finally {
    Object.assign(globalThis, previous);
    dom.window.close();
  }
});
