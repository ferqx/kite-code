import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { commentReader, saveComments } from '../../electron/pptx-comments';
import { openDeck } from '../../electron/pptx-edit';
import { saveStructure } from '../../electron/pptx-parts';

const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const ms = 'http://schemas.microsoft.com/office/2018/10/relationships';
const m = 'http://schemas.microsoft.com/office/powerpoint/2018/8/main';
const part = 'ppt/slides/slide1.xml',
  second = 'ppt/slides/slide2.xml';
const string = (zip: JSZip, name: string) => zip.file(name)!.async('string');
function deck(classic: boolean) {
  const zip = new JSZip();
  const relations = (body: string) =>
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    body +
    '</Relationships>';
  const ref = (id: number, type: string, path: string) =>
    '<Relationship Id="rId' + id + '" Type="' + type + '" Target="' + path + '"/>';
  const authorFile = classic ? 'commentAuthors.xml' : 'authors.xml';
  zip.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
  );
  zip.file(
    'ppt/presentation.xml',
    '<p:presentation xmlns:p="' +
      p +
      '" xmlns:r="' +
      r +
      '"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>',
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    relations(
      ref(1, r + '/slide', part.slice(4)) +
        ref(2, r + '/slide', second.slice(4)) +
        ref(3, classic ? r + '/commentAuthors' : ms + '/authors', authorFile),
    ),
  );
  zip.file(
    'ppt/' + authorFile,
    classic
      ? '<cmAuthorLst xmlns="' +
          p +
          '"><cmAuthor id="0" name="Tester" initials="T" lastIdx="1" clrIdx="0"/></cmAuthorLst>'
      : '<authorLst xmlns="' + m + '"><author id="A" name="Tester"/></authorLst>',
  );
  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    relations(ref(2, (classic ? r : ms) + '/comments', '../comments/comment1.xml')),
  );
  zip.file(
    'ppt/comments/comment1.xml',
    classic
      ? '<cmLst xmlns="' +
          p +
          '"><cm idx="1" authorId="0"><pos x="1920" y="1080"/><text>Original</text></cm></cmLst>'
      : '<cmLst xmlns="' +
          m +
          '" xmlns:a="' +
          a +
          '"><cm id="C" authorId="A"><pos x="3048000" y="1714500"/><txBody><a:p><a:r><a:t>Original</a:t></a:r></a:p></txBody><replyLst><reply authorId="A"><txBody><a:p><a:r><a:t>Reply</a:t></a:r></a:p></txBody></reply></replyLst></cm></cmLst>',
  );
  for (const slide of [part, second])
    zip.file(slide, '<p:sld xmlns:p="' + p + '"><p:cSld><p:spTree/></p:cSld></p:sld>');
  return zip;
}
async function withXml(fn: () => Promise<void>) {
  const { window } = new JSDOM();
  const previous = { DOMParser: globalThis.DOMParser, XMLSerializer: globalThis.XMLSerializer };
  Object.assign(globalThis, { DOMParser: window.DOMParser, XMLSerializer: window.XMLSerializer });
  try {
    await fn();
  } finally {
    Object.assign(globalThis, previous);
    window.close();
  }
}
for (const classic of [false, true])
  test((classic ? 'classic' : 'modern') + ' native comment round trip and slide deletion', () =>
    withXml(async () => {
      const zip = deck(classic);
      const load = async () =>
        commentReader(zip)(
          part,
          new DOMParser().parseFromString(await string(zip, part), 'application/xml'),
        );
      const pins = await load();
      expect(pins[0]).toMatchObject({ x: 0.25, y: 0.25, author: 'Tester', text: 'Original' });
      if (!classic) expect(pins[0]?.replies).toEqual([{ author: 'Tester', text: 'Reply' }]);
      const added = { x: 0.5, y: 0.5, text: '中文 & <test>\nLine two' };
      await saveComments(zip, part, [...pins, added], pins);
      const saved = await load();
      expect(saved[0]).toEqual(pins[0]);
      expect(saved[1]).toMatchObject({ ...added, author: 'Kite' });
      await saveComments(zip, part, [{ ...saved[0]!, text: 'Updated' }], saved);
      expect(await load()).toEqual([{ ...pins[0]!, text: 'Updated' }]);
      await saveStructure(zip, [part, second], [second], new Map(), new Map(), new Map());
      expect(zip.file('ppt/comments/comment1.xml')).toBeNull();
    }),
  );
test('export migrates an unvisited Kite pin without duplicating it', () =>
  withXml(async () => {
    const zip = deck(false);
    zip.file(
      second,
      '<p:sld xmlns:p="' +
        p +
        '"><p:cSld><p:spTree/></p:cSld><p:extLst><p:ext uri="{BA81BE85-D729-40B4-A588-BF1E935E1C91}"><k:comments xmlns:k="urn:kite:slide-comments:1"><k:comment x="0.5" y="0.5">旧评论</k:comment></k:comments></p:ext></p:extLst></p:sld>',
    );
    const input = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
    const editor = await openDeck(input);
    const bytes = await editor.save(new Map(), [part, second], [part, second]);
    const out = await JSZip.loadAsync(bytes);
    expect(await string(out, second)).not.toContain('urn:kite:slide-comments');
    expect(await string(out, second)).toContain('commentRel');
    const loaded = await (await openDeck(bytes)).load(second);
    expect(loaded.pins).toHaveLength(1);
    expect(loaded.pins?.[0]).toMatchObject({ author: 'Kite', text: '旧评论', x: 0.5, y: 0.5 });
  }));
