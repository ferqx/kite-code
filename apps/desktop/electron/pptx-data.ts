import type { Shape } from './pptx-edit';

export const kinds = [
  'bar',
  'line',
  'pie',
  'area',
  'scatter',
  'histogram',
  'waterfall',
  'funnel',
  'treemap',
  'table',
] as const;
export type DataKind = (typeof kinds)[number];
export type ChartOptions = {
  palette?: string[];
  labels?: boolean;
  grid?: boolean;
  legend?: boolean;
};
export type DataBlock = {
  kind: DataKind;
  rows: string[][];
  options?: ChartOptions;
  externalTable?: true;
};
const ns = 'urn:kite:powerpoint:chart-data:1';
const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
export const colors = ['3976CA', '20A38E', 'F4AC47', '9B73D8', 'E46C77', '489BBF'];
const esc = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const n = (x: number) => Math.round(x);
export function validData({ kind, rows, options }: DataBlock) {
  if (options !== undefined) {
    if (
      !options ||
      typeof options !== 'object' ||
      Object.keys(options).some((key) => !['palette', 'labels', 'grid', 'legend'].includes(key))
    )
      return false;
    if (
      [options.labels, options.grid, options.legend].some(
        (v) => v !== undefined && typeof v !== 'boolean',
      )
    )
      return false;
    const palette = options.palette;
    if (
      palette !== undefined &&
      (!Array.isArray(palette) ||
        palette.length > colors.length ||
        !palette.every((v) => typeof v === 'string' && /^[a-f0-9]{6}$/i.test(v)))
    )
      return false;
  }
  if (
    !kinds.includes(kind) ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > (kind === 'histogram' ? 500 : kind === 'table' ? 24 : 32)
  )
    return false;
  if (
    !rows.every(
      (row) =>
        Array.isArray(row) &&
        row.length &&
        row.length <= 12 &&
        row.every((v) => typeof v === 'string' && v.length <= 160 && !/[\p{Cc}\p{Cs}]/u.test(v)),
    )
  )
    return false;
  if (kind === 'table') return rows.every((row) => row.length === rows[0]!.length);
  const number = (v: string) =>
    v.trim() !== '' &&
    Number.isFinite(Number(v)) &&
    Math.abs(Number(v)) <= 1e12 &&
    (Number(v) === 0 || Math.abs(Number(v)) >= 1e-9);
  return (
    rows.every(
      (row) =>
        row.length === (kind === 'histogram' ? 1 : 2) &&
        number(row.at(-1)!) &&
        (kind === 'scatter' ? number(row[0]!) : !!row[0]!.trim()) &&
        (!['pie', 'funnel', 'treemap'].includes(kind) || Number(row[1]) > 0),
    ) &&
    (!['line', 'area', 'histogram'].includes(kind) || rows.length >= 2)
  );
}
function tableCells(table: Element) {
  return Array.from(table.getElementsByTagNameNS(a, 'tr'), (row) =>
    Array.from(row.getElementsByTagNameNS(a, 'tc')),
  );
}
function externalTable(table: Element) {
  const graphic = table.parentElement;
  if (
    graphic?.namespaceURI !== a ||
    graphic.localName !== 'graphicData' ||
    graphic.getAttribute('uri') !== 'http://schemas.openxmlformats.org/drawingml/2006/table' ||
    graphic.children.length !== 1
  )
    return;
  const cells = tableCells(table);
  if (
    !cells.length ||
    table.getElementsByTagNameNS(a, 'gridCol').length !== cells[0]!.length ||
    cells.flat().some((cell) => {
      const runs = cell.getElementsByTagNameNS(a, 't');
      return (
        runs.length !== 1 ||
        runs[0]!.parentElement?.localName !== 'r' ||
        cell.getElementsByTagNameNS(a, 'p').length !== 1 ||
        cell.getElementsByTagNameNS(a, 'r').length !== 1 ||
        ['gridSpan', 'rowSpan', 'hMerge', 'vMerge'].some((name) => cell.hasAttribute(name)) ||
        ['fld', 'br', 'hlinkClick', 'hlinkMouseOver'].some(
          (tag) => cell.getElementsByTagNameNS(a, tag).length,
        )
      );
    })
  )
    return;
  const rows = cells.map((row) =>
    row.map((cell) => cell.getElementsByTagNameNS(a, 't')[0]!.textContent ?? ''),
  );
  const result: DataBlock = { kind: 'table', rows, externalTable: true };
  return validData(result) ? result : undefined;
}

export function sameTableDimensions(source: DataBlock, target: DataBlock) {
  return (
    !source.externalTable ||
    (target.kind === 'table' &&
      target.rows.length === source.rows.length &&
      target.rows.every((row, i) => row.length === source.rows[i]?.length))
  );
}

function patchExternalTable(node: Element, data: DataBlock, width: number, height: number) {
  const table = node.getElementsByTagNameNS(a, 'tbl')[0];
  const source = table && externalTable(table);
  if (!table || !source || !sameTableDimensions(source, data)) throw Error('pptx_table');
  for (const [r, row] of tableCells(table).entries()) {
    for (const [c, cell] of row.entries()) {
      const value = data.rows[r]![c]!;
      if (value !== source.rows[r]![c]) cell.getElementsByTagNameNS(a, 't')[0]!.textContent = value;
    }
  }
  const transform = node.getElementsByTagNameNS(p, 'xfrm')[0];
  const extent = transform?.getElementsByTagNameNS(a, 'ext')[0];
  if (!extent) throw Error('pptx_table');
  const resize = (tag: string, field: string, previous: number, target: number) => {
    if (previous === target) return;
    const axis = Array.from(table.getElementsByTagNameNS(a, tag));
    const values = axis.map((part) => Number(part.getAttribute(field)));
    if (values.some((value) => !Number.isSafeInteger(value) || value < 1))
      throw Error('pptx_table');
    const total = values.reduce((sum, value) => sum + value, 0);
    let offset = 0;
    let last = 0;
    for (const [index, item] of axis.entries()) {
      offset += values[index]!;
      const next = Math.round((target * offset) / total);
      if (next <= last) throw Error('pptx_table');
      item.setAttribute(field, String(next - last));
      last = next;
    }
  };
  resize('gridCol', 'w', Number(extent.getAttribute('cx')), width);
  resize('tr', 'h', Number(extent.getAttribute('cy')), height);
}

export function readData(node: Element): DataBlock | undefined {
  if (node.localName === 'graphicFrame') {
    const table = node.getElementsByTagNameNS(a, 'tbl')[0];
    if (!table) return;
    if (!node.firstElementChild?.getElementsByTagNameNS(ns, 'table').length)
      return externalTable(table);
    const rows = Array.from(table.getElementsByTagNameNS(a, 'tr'), (row) =>
      Array.from(row.getElementsByTagNameNS(a, 'tc'), (cell) =>
        Array.from(cell.getElementsByTagNameNS(a, 't'), (t) => t.textContent ?? '').join(''),
      ),
    );
    if (
      table.querySelector('[gridSpan],[rowSpan],[hMerge],[vMerge]') ||
      !validData({ kind: 'table', rows })
    )
      return;
    return { kind: 'table', rows };
  }
  if (node.localName !== 'grpSp') return;
  const raw = node.firstElementChild?.getElementsByTagNameNS(ns, 'data')[0]?.textContent;
  if (!raw || raw.length > 40000) return;
  try {
    const data = JSON.parse(raw) as DataBlock;
    if (validData(data) && data.kind !== 'table')
      return { kind: data.kind, rows: data.rows, options: data.options };
  } catch {
    return;
  }
  return undefined;
}

function tableXml(rows: string[][], w: number, h: number) {
  const cols = rows[0]!.length;
  const grid = rows[0]!.map(() => `<a:gridCol w="${n(w / cols)}"/>`).join('');
  const lines = rows
    .map(
      (row, i) =>
        `<a:tr h="${n(h / rows.length)}">${row.map((v) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1400" b="${i ? 0 : 1}"><a:solidFill><a:srgbClr val="${i ? '243746' : 'FFFFFF'}"/></a:solidFill></a:rPr><a:t>${esc(v)}</a:t></a:r></a:p></a:txBody><a:tcPr anchor="ctr"><a:solidFill><a:srgbClr val="${i ? (i % 2 ? 'E8EFF9' : 'F6F8FC') : '28589A'}"/></a:solidFill></a:tcPr></a:tc>`).join('')}</a:tr>`,
    )
    .join('');
  return `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${grid}</a:tblGrid>${lines}</a:tbl></a:graphicData></a:graphic>`;
}

type Pt = [number, number];
function chartXml(data: DataBlock, allocate: () => number) {
  const { kind, rows } = data;
  let values = rows.map((r) => Number(r.at(-1))),
    labels = rows.map((r) => r[0]!);
  const out: string[] = [];
  function draw(
    x: number,
    y: number,
    w: number,
    h: number,
    color: string,
    text = '',
    geometry = 'rect',
    path = '',
  ) {
    const id = allocate();
    const geom = path || `<a:prstGeom prst="${geometry}"><a:avLst/></a:prstGeom>`;
    const fill = color ? `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>` : '<a:noFill/>';
    const body = text
      ? `<p:txBody><a:bodyPr wrap="none" anchor="ctr" lIns="0" rIns="0" tIns="0" bIns="0"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="1050"><a:solidFill><a:srgbClr val="243746"/></a:solidFill></a:rPr><a:t>${esc(text)}</a:t></a:r></a:p></p:txBody>`
      : '';
    out.push(
      `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Chart ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${n(x * 10000)}" y="${n(y * 10000)}"/><a:ext cx="${Math.max(1, n(w * 10000))}" cy="${Math.max(1, n(h * 10000))}"/></a:xfrm>${geom}${fill}<a:ln><a:noFill/></a:ln></p:spPr>${body}</p:sp>`,
    );
  }
  function polygon(pts: Pt[], color: string) {
    const xml = pts
      .map(([x, y], i) => {
        const cmd = i ? 'lnTo' : 'moveTo';
        return `<a:${cmd}><a:pt x="${n(x * 100)}" y="${n(y * 100)}"/></a:${cmd}>`;
      })
      .join('');
    draw(
      0,
      0,
      800,
      450,
      color,
      '',
      '',
      `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="80000" h="45000">${xml}<a:close/></a:path></a:pathLst></a:custGeom>`,
    );
  }
  const label = (x: number, y: number, w: number, value: string) => draw(x, y, w, 32, '', value);
  draw(0, 0, 800, 450, 'FFFFFF');
  if (kind === 'histogram') {
    const low = Math.min(...values),
      high = Math.max(...values);
    const bins = low === high ? 1 : Math.min(10, Math.ceil(Math.sqrt(values.length)));
    const step = (high - low || 1) / bins;
    const counts = Array<number>(bins).fill(0);
    for (const value of values) {
      const i = Math.min(bins - 1, Math.floor((value - low) / step));
      counts[i] = counts[i]! + 1;
    }
    labels = counts.map((_, i) => String(+(low + step * i).toPrecision(4)));
    values = counts;
  }
  const count = values.length,
    sum = values.reduce((acc, v) => acc + v, 0);
  const options = data.options ?? {};
  const color = (i: number) => options.palette?.[i % colors.length] ?? colors[i % colors.length]!;
  const axes = options.labels !== false,
    grid = options.grid ?? kind !== 'bar';
  const legend = options.legend ?? kind === 'pie';
  const short = (s: string) =>
    Array.from(s).length > 10 ? Array.from(s).slice(0, 9).join('') + '…' : s;
  const num = (v: number) => String(+v.toPrecision(4));
  if (kind === 'pie') {
    const center = legend ? 231 : 400;
    let start = -Math.PI / 2;
    values.forEach((v, i) => {
      const angle = (v / sum) * 2 * Math.PI,
        steps = Math.max(3, Math.ceil(angle * 18));
      const pts: Pt[] = [[center, 225]];
      for (let j = 0; j <= steps; j++) {
        const t = start + (j / steps) * angle;
        pts.push([center + 182 * Math.cos(t), 225 + 182 * Math.sin(t)]);
      }
      polygon(pts, color(i));
      start += angle;
      const y = 30 + (i * 385) / count;
      if (!legend) return;
      draw(460, y + 5, 19, 19, color(i));
      label(480, y, 300, short(labels[i]!) + '  ' + num((100 * v) / sum) + '%');
    });
  } else if (kind === 'treemap') {
    function divide(indices: number[], x: number, y: number, w: number, h: number) {
      if (indices.length === 1) {
        const i = indices[0]!;
        draw(x + 2, y + 2, Math.max(0.1, w - 4), Math.max(0.1, h - 4), color(i));
        if (w > 85 && h > 40)
          label(x, y + h / 2 - 16, w, short(labels[i]!) + ' ' + num(values[i]!));
        return;
      }
      const total = indices.reduce((acc, i) => acc + values[i]!, 0);
      let k = 1,
        partial = values[indices[0]!]!;
      while (k < indices.length - 1 && partial < total / 2) {
        partial += values[indices[k++]!]!;
      }
      const fraction = partial / total;
      if (w >= h) {
        divide(indices.slice(0, k), x, y, w * fraction, h);
        divide(indices.slice(k), x + w * fraction, y, w * (1 - fraction), h);
      } else {
        divide(indices.slice(0, k), x, y, w, h * fraction);
        divide(indices.slice(k), x, y + h * fraction, w, h * (1 - fraction));
      }
    }
    divide(
      values.map((_, i) => i).sort((i, j) => values[j]! - values[i]!),
      12,
      12,
      776,
      426,
    );
  } else if (kind === 'funnel') {
    const ratio = 510 / Math.max(...values);
    values.forEach((v, i) => {
      const y = 20 + (410 * i) / count,
        h = 410 / count - 4,
        half = (v * ratio) / 2,
        below = ((values[i + 1] ?? v) * ratio) / 2;
      polygon(
        [
          [275 - half, y],
          [275 + half, y],
          [275 + below, y + h],
          [275 - below, y + h],
        ],
        color(i),
      );
      label(540, y + h / 2 - 16, 240, short(labels[i]!) + ' ' + num(v));
    });
  } else if (kind === 'bar') {
    const min = Math.min(0, ...values),
      max = Math.max(0, ...values),
      x = (v: number) => 160 + ((v - min) / (max - min || 1)) * 530;
    if (grid) for (let i = 0; i <= 4; i++) draw(160 + i * 132.5, 16, 1, 414, 'E4EAF2');
    values.forEach((v, i) => {
      const y = 20 + (410 * (i + 0.5)) / count,
        h = 240 / count;
      if (axes) label(4, y - 16, 145, short(labels[i]!));
      draw(Math.min(x(0), x(v)), y - h / 2, Math.abs(x(v) - x(0)), h, color(0));
      label(696, y - 16, 95, num(v));
    });
  } else {
    const levels = [0];
    for (const v of values) levels.push(levels.at(-1)! + v);
    const points = kind === 'waterfall' ? levels : values;
    const min = Math.min(0, ...points),
      max = Math.max(0, ...points),
      y = (v: number) => 380 - ((v - min) / (max - min || 1)) * 330;
    for (let i = 0; i <= 4; i++) {
      const v = min + ((max - min) * i) / 4;
      const row = 380 - (330 * i) / 4;
      if (grid) draw(86, row, 678, 2, 'E4EAF2');
      if (axes) label(0, row - 16, 84, num(v));
    }
    const step = 678 / count;
    const xs = labels.map(Number);
    const left = Math.min(...xs),
      right = Math.max(...xs);
    const pts: Pt[] = values.map((v, i) => [
      kind === 'scatter'
        ? 86 + ((xs[i]! - left) / (right - left || 1)) * 678
        : 86 + step * (i + 0.5),
      y(v),
    ]);
    if (kind === 'area') polygon([[pts[0]![0], y(0)], ...pts, [pts.at(-1)![0], y(0)]], 'BAD3F5');
    pts.forEach(([x, cy], i) => {
      if (kind === 'histogram' || kind === 'waterfall') {
        const waterfall = kind === 'waterfall';
        const top = y(waterfall ? levels[i + 1]! : values[i]!),
          base = y(waterfall ? levels[i]! : 0);
        draw(
          x - step * (waterfall ? 0.34 : 0.495),
          Math.min(top, base),
          step * (waterfall ? 0.68 : 0.99),
          Math.abs(top - base),
          waterfall ? (values[i]! < 0 ? color(1) : color(0)) : color(0),
        );
        if (waterfall && i < count - 1) draw(x + step * 0.34, top, step * 0.32, 2, '8492A8');
      } else {
        const prev = pts[i - 1];
        if (prev && kind !== 'scatter')
          polygon(
            [
              [prev[0], prev[1] - 3],
              [x, cy - 3],
              [x, cy + 3],
              [prev[0], prev[1] + 3],
            ],
            color(0),
          );
        draw(x - 7, cy - 7, 14, 14, color(0), '', 'ellipse');
      }
      if (axes && kind !== 'scatter' && i % Math.ceil(count / 7) === 0)
        label(x - step / 2, 394, step, short(labels[i]!));
    });
    if (axes && kind === 'scatter')
      for (let i = 0; i <= 4; i++)
        label(36 + (678 * i) / 4, 394, 100, num(left + ((right - left) * i) / 4));
  }
  if (legend && !['pie', 'treemap', 'funnel'].includes(kind)) {
    draw(306, 18, 15, 15, color(0));
    label(324, 10, kind === 'waterfall' ? 76 : 150, kind === 'waterfall' ? '+' : 'Series 1');
    if (kind === 'waterfall') {
      draw(412, 18, 15, 15, color(1));
      label(430, 10, 76, '−');
    }
  }
  return out.join('');
}

export function writeData(doc: Document, s: Shape, allocate: () => number, replace?: Element) {
  if (!s.data || !s.box || !validData(s.data) || !/^\d+$/.test(s.id)) throw Error('pptx_data');
  const { w, h, x, y } = s.box;
  if (s.data.externalTable) {
    if (!replace || s.data.kind !== 'table') throw Error('pptx_table');
    patchExternalTable(replace, s.data, w, h);
    return;
  }
  const xf = `<a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/>`;
  const nv = `<p:cNvPr id="${s.id}" name="${esc(s.name ?? s.data.kind)}"`;
  const xml =
    s.data.kind === 'table'
      ? `<p:graphicFrame xmlns:p="${p}" xmlns:a="${a}"><p:nvGraphicFramePr>${nv}><a:extLst><a:ext uri="{9B13AD16-0C87-4741-B4FB-E6F77C86D910}"><k:table xmlns:k="${ns}"/></a:ext></a:extLst></p:cNvPr><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm>${xf}</p:xfrm>${tableXml(s.data.rows, w, h)}</p:graphicFrame>`
      : `<p:grpSp xmlns:p="${p}" xmlns:a="${a}"><p:nvGrpSpPr>${nv}><a:extLst><a:ext uri="{9B13AD16-0C87-4741-B4FB-E6F77C86D910}"><k:data xmlns:k="${ns}">${esc(JSON.stringify(s.data))}</k:data></a:ext></a:extLst></p:cNvPr><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm>${xf}<a:chOff x="0" y="0"/><a:chExt cx="8000000" cy="4500000"/></a:xfrm></p:grpSpPr>${chartXml(s.data, allocate)}</p:grpSp>`;
  const parsed = new DOMParser().parseFromString(xml, 'application/xml');
  if (parsed.querySelector('parsererror')) throw Error('pptx_data_xml');
  const el = doc.importNode(parsed.documentElement, true);
  if (replace && s.data.kind !== 'table') {
    const old = replace.getElementsByTagNameNS(p, 'spPr')[0];
    if (old) el.getElementsByTagNameNS(p, 'spPr')[0]?.replaceWith(old.cloneNode(true));
  }
  if (replace) replace.replaceWith(el);
  else {
    const tree = doc.getElementsByTagNameNS(p, 'spTree')[0]!;
    tree.insertBefore(
      el,
      Array.from(tree.children).find((child) => child.localName === 'extLst') ?? null,
    );
  }
}
