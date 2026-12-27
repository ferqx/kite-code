import { previewUtf8 } from '@kite-ai/trajectory';
import { SaxesParser, type SaxesTagNS } from 'saxes';

const svgNamespace = 'http://www.w3.org/2000/svg';
const htmlNamespace = 'http://www.w3.org/1999/xhtml';
const xlinkNamespace = 'http://www.w3.org/1999/xlink';
const svgDataHeader = /^data:image\/svg\+xml(?:;charset=utf-8)?;base64,/i;

// Strip ordinary declarations without resolving them. Never expand an internal
// subset, whether the document is the preview itself or an embedded slide.
export function readSvgSource(bytes: Uint8Array) {
  const svg = previewUtf8(bytes)?.replace(
    /<!DOCTYPE\s+svg(?:\s+(?:PUBLIC\s+(?:"[^"]*"|'[^']*')\s+|SYSTEM\s+)(?:"[^"]*"|'[^']*'))?\s*>/u,
    '',
  );
  if (!svg || /<!(?:DOCTYPE|ENTITY)\b/u.test(svg)) return;
  return svg.replace(/^\s*<\?xml\b[^?]*\?>/u, '');
}

function styles(tag: SaxesTagNS) {
  const fields = new Map<string, string>();
  for (const rule of tag.attributes.style?.value.split(';') ?? []) {
    const colon = rule.indexOf(':');
    if (colon > 0) fields.set(rule.slice(0, colon).trim(), rule.slice(colon + 1).trim());
  }
  return fields;
}

function fontSize(value: string | undefined) {
  const font = /^(\d+(?:\.\d+)?)(pt|px)$/.exec(value ?? '');
  if (!font) return;
  const size = Number(font[1]) * (font[2] === 'pt' ? 4 / 3 : 1);
  return size > 0 && size <= 1024 ? size : undefined;
}

function textParagraph(tags: SaxesTagNS[], text: string) {
  const [, , paragraph, span] = tags;
  if (!paragraph) return;
  const block = styles(paragraph);
  const run = span && styles(span);
  const size = fontSize(run?.get('font-size') ?? block.get('font-size'));
  const whiteSpace = run?.get('white-space') ?? block.get('white-space');
  // Office exports empty paragraphs both as empty spans and as a bare NBSP.
  if (!text.trim()) return { size, whiteSpace, content: text };
  const fill = run?.get('color') ?? '';
  if (!run || !size || !/^#[0-9a-f]{6}$/i.test(fill)) return;
  const alignment = block.get('text-align');
  const anchor = alignment === 'center' ? 'middle' : alignment === 'right' ? 'end' : 'start';
  const weight = run.get('font-weight') === 'bold' ? 'bold' : 'normal';
  const content = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return { size, whiteSpace, content, label: { anchor, weight, fill } };
}

type TextParagraph = NonNullable<ReturnType<typeof textParagraph>>;

function textBox(tags: SaxesTagNS[], paragraphs: TextParagraph[]) {
  const [box, column] = tags;
  const firstSize = paragraphs.find((paragraph) => paragraph.label)?.size;
  if (!box || !column || !firstSize) return;
  const layout = styles(column);
  if (layout.get('display') !== 'flex') return;
  if (paragraphs.length > 1 && layout.get('flex-direction') !== 'column') return;
  const x = Number(box.attributes.x?.value ?? 0);
  const y = Number(box.attributes.y?.value ?? 0);
  const width = Number(box.attributes.width?.value);
  const height = Number(box.attributes.height?.value);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return;
  let previousSize = firstSize;
  const rows = paragraphs.map(({ size = previousSize, label, whiteSpace, content }) => {
    previousSize = size;
    const space = whiteSpace ?? layout.get('white-space');
    const lines =
      space && ['pre', 'pre-wrap', 'pre-line', 'break-spaces'].includes(space)
        ? content.split(/\r\n?|\n/)
        : [content];
    return { size, label, lines };
  });
  const total = rows.reduce((sum, row) => sum + row.size * 1.2 * row.lines.length, 0);
  let top = layout.get('justify-content') === 'center' ? (height - total) / 2 : 0;
  const labels: string[] = [];
  for (const { size, label, lines } of rows) {
    for (const content of lines) {
      const baseline = top + size * 0.95;
      top += size * 1.2;
      if (!label || !content.trim()) continue;
      const { anchor, fill, weight } = label;
      const left = anchor === 'middle' ? width / 2 : anchor === 'end' ? width : 0;
      labels.push(
        `<text x="${left}" y="${baseline}" text-anchor="${anchor}" fill="${fill}" font-size="${size}" font-family="sans-serif" font-weight="${weight}">${content}</text>`,
      );
    }
  }
  return `<svg x="${x}" y="${y}" width="${width}" height="${height}" overflow="hidden">${labels.join('')}</svg>`;
}

// Keep the slide in its own image viewport. Only decode one level of inline SVG
// from the bounded source, never an external reference or a nested image chain.
function embeddedSlide(value: string) {
  const header = svgDataHeader.exec(value);
  if (!header) return;
  const data = value.slice(header[0].length).replace(/[ \t\r\n]/g, '');
  if (!/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) return;
  const slide = readSvgSource(Buffer.from(data, 'base64'));
  if (!slide) return;
  const rendered = renderDocument(slide, false);
  if (rendered === slide) return;
  return `data:image/svg+xml;base64,${Buffer.from(rendered).toString('base64')}`;
}

// librsvg ignores foreignObject. Translate only Office columns with one styled
// span per paragraph. Never send HTML, URLs, or arbitrary styles to a browser.
export function renderSvgTextBoxes(svg: string) {
  return renderDocument(svg, true);
}

function renderDocument(svg: string, includeSlides: boolean) {
  if (!svg.includes('<foreignObject') && !(includeSlides && /data:image\/svg\+xml/i.test(svg)))
    return svg;
  const parser = new SaxesParser({ xmlns: true });
  const parts: string[] = [];
  let depth = 0,
    cursor = 0;
  let box:
    | {
        depth: number;
        start: number;
        tags: SaxesTagNS[];
        paragraphs: TextParagraph[];
        text: string;
        length: number;
      }
    | undefined;
  // XML normalizes whitespace and character references, so decoded length
  // cannot locate a wrapped Base64 payload in the original source.
  const hrefEnds = new Map<string, number>();
  if (includeSlides)
    parser.on('attribute', ({ name }) => {
      if (name === 'href' || name === 'xlink:href') hrefEnds.set(name, parser.position - 1);
    });
  parser.on('opentag', (tag) => {
    depth++;
    if (depth === 1 && (tag.local !== 'svg' || tag.uri !== svgNamespace))
      throw Error('native_image_display_format_unsupported');
    if (depth > 128) throw Error('native_image_display_format_unsupported');
    if (box) {
      const index = depth - box.depth;
      if (
        index !== box.tags.length ||
        tag.uri !== htmlNamespace ||
        tag.local !== ['', 'div', 'div', 'span'][index] ||
        Object.values(tag.attributes).some(
          (attr) =>
            attr.name !== 'style' && !(attr.name === 'xmlns' && attr.value === htmlNamespace),
        )
      ) {
        box = undefined;
      } else box.tags.push(tag);
    } else if (
      tag.name === 'foreignObject' &&
      tag.uri === svgNamespace &&
      Object.keys(tag.attributes).every((key) => ['x', 'y', 'width', 'height'].includes(key))
    ) {
      box = {
        depth,
        start: svg.lastIndexOf('<', parser.position - 1),
        tags: [tag],
        paragraphs: [],
        text: '',
        length: 0,
      };
    } else if (includeSlides && tag.uri === svgNamespace && tag.local === 'image') {
      const { href, 'xlink:href': xlink } = tag.attributes;
      // SVG href takes precedence, irrespective of the order of the attributes.
      const link = href ?? (xlink?.uri === xlinkNamespace ? xlink : undefined);
      if (!link) return;
      const end = hrefEnds.get(link.name);
      if (end === undefined) return;
      const replacement = embeddedSlide(link.value);
      if (replacement) {
        const start = svg.lastIndexOf(svg[end]!, end - 1) + 1;
        parts.push(svg.slice(cursor, start), replacement);
        cursor = end;
      }
    }
  });
  const collectText = (value: string) => {
    if (!box) return;
    if (depth === box.depth + 3) {
      box.length += value.length;
      if (box.length > 4096) box = undefined;
      else box.text += value;
    } else if (value.trim()) box = undefined;
  };
  parser.on('text', collectText);
  parser.on('cdata', collectText);
  parser.on('closetag', () => {
    if (box && depth === box.depth + 2) {
      const paragraph = textParagraph(box.tags, box.text);
      if (paragraph && box.paragraphs.length < 4096) {
        box.paragraphs.push(paragraph);
        // Keep the foreignObject and its column for the next paragraph.
        box.tags.length = 2;
        box.text = '';
      } else box = undefined;
    } else if (box && depth === box.depth) {
      const label = textBox(box.tags, box.paragraphs);
      if (label) {
        parts.push(svg.slice(cursor, box.start), label);
        cursor = parser.position;
      }
      box = undefined;
    }
    depth--;
  });
  try {
    parser.write(svg).close();
  } catch {
    return svg;
  }
  return parts.length ? parts.join('') + svg.slice(cursor) : svg;
}
