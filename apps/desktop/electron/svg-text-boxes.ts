import { SaxesParser, type SaxesTagNS } from 'saxes';

const svgNamespace = 'http://www.w3.org/2000/svg';
const htmlNamespace = 'http://www.w3.org/1999/xhtml';

function styles(tag: SaxesTagNS) {
  const fields = new Map<string, string>();
  for (const rule of tag.attributes.style?.value.split(';') ?? []) {
    const colon = rule.indexOf(':');
    if (colon > 0) fields.set(rule.slice(0, colon).trim(), rule.slice(colon + 1).trim());
  }
  return fields;
}

function textBox(tags: SaxesTagNS[], text: string) {
  const [box, column, paragraph, span] = tags;
  if (!box || !column || !paragraph || !span || !text.trim() || text.length > 4096) return;
  const layout = styles(column);
  const run = styles(span);
  const font = /^(\d+(?:\.\d+)?)(pt|px)$/.exec(run.get('font-size') ?? '');
  const fill = run.get('color') ?? '';
  if (layout.get('display') !== 'flex' || !font || !/^#[0-9a-f]{6}$/i.test(fill)) return;
  const size = Number(font[1]) * (font[2] === 'pt' ? 4 / 3 : 1);
  const x = Number(box.attributes.x?.value ?? 0);
  const y = Number(box.attributes.y?.value ?? 0);
  const width = Number(box.attributes.width?.value);
  const height = Number(box.attributes.height?.value);
  if (
    ![x, y, width, height].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0 ||
    size <= 0 ||
    size > 1024
  )
    return;
  const alignment = styles(paragraph).get('text-align');
  const anchor = alignment === 'center' ? 'middle' : alignment === 'right' ? 'end' : 'start';
  const left = anchor === 'middle' ? width / 2 : anchor === 'end' ? width : 0;
  const top = layout.get('justify-content') === 'center' ? (height - size * 1.2) / 2 : 0;
  const weight = run.get('font-weight') === 'bold' ? 'bold' : 'normal';
  const content = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<svg x="${x}" y="${y}" width="${width}" height="${height}" overflow="hidden"><text x="${left}" y="${top + size * 0.95}" text-anchor="${anchor}" fill="${fill}" font-size="${size}" font-family="sans-serif" font-weight="${weight}">${content}</text></svg>`;
}

// librsvg ignores foreignObject. Translate only the single-run text boxes emitted
// by the Office exporter. Never send HTML, URLs, or arbitrary styles to a browser.
export function renderSvgTextBoxes(svg: string) {
  if (!svg.includes('<foreignObject')) return svg;
  const parser = new SaxesParser({ xmlns: true });
  const parts: string[] = [];
  let depth = 0,
    cursor = 0;
  let box: { depth: number; start: number; tags: SaxesTagNS[]; text: string } | undefined;
  parser.on('opentag', (tag) => {
    depth++;
    if (depth > 128) throw Error('native_image_display_format_unsupported');
    if (box) {
      const index = depth - box.depth;
      if (
        index !== box.tags.length ||
        tag.uri !== htmlNamespace ||
        tag.local !== ['', 'div', 'div', 'span'][index] ||
        Object.keys(tag.attributes).some((key) => key !== 'style')
      ) {
        box = undefined;
      } else box.tags.push(tag);
    } else if (
      tag.name === 'foreignObject' &&
      tag.uri === svgNamespace &&
      Object.keys(tag.attributes).every((key) => ['x', 'y', 'width', 'height'].includes(key))
    ) {
      box = { depth, start: svg.lastIndexOf('<', parser.position - 1), tags: [tag], text: '' };
    }
  });
  parser.on('text', (value) => {
    if (!box) return;
    if (depth === box.depth + 3) box.text += value;
    else if (value.trim()) box = undefined;
  });
  parser.on('closetag', () => {
    if (box && depth === box.depth) {
      const label = textBox(box.tags, box.text);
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
