export type SlidePin = {
  x: number;
  y: number;
  text: string;
  source?: string;
  author?: string;
  replies?: { author?: string; text: string }[];
};
const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const ns = 'urn:kite:slide-comments:1';
const uri = '{BA81BE85-D729-40B4-A588-BF1E935E1C91}';

function extension(doc: Document) {
  const list = Array.from(doc.documentElement.children).find(
    (el) => el.namespaceURI === p && el.localName === 'extLst',
  );
  const ext =
    list &&
    Array.from(list.children).find(
      (el) => el.namespaceURI === p && el.localName === 'ext' && el.getAttribute('uri') === uri,
    );
  return { list, ext };
}
export function readPins(doc: Document): SlidePin[] {
  const root = extension(doc).ext?.firstElementChild;
  if (root?.namespaceURI !== ns || root.localName !== 'comments') return [];
  const result: SlidePin[] = [];
  for (const el of root.children) {
    if (el.namespaceURI !== ns || el.localName !== 'comment') continue;
    const x = Number(el.getAttribute('x')),
      y = Number(el.getAttribute('y'));
    const text = el.textContent ?? '';
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1 && text.trim() && text.length <= 4000)
      result.push({ x, y, text });
    if (result.length >= 500) break;
  }
  return result;
}
export function removePins(doc: Document) {
  const { list, ext } = extension(doc);
  ext?.remove();
  if (list && !list.childElementCount) list.remove();
}
