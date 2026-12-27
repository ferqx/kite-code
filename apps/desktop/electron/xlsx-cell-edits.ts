import type JSZip from 'jszip';
import type { DocumentEdit } from './office-document-edit';
import {
  attr,
  children,
  one,
  part,
  type Replacement,
  replaceXml,
  unsupported,
  type XmlNode,
  xmlText,
} from './office-document-xml';

const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNs = 'http://schemas.openxmlformats.org/package/2006/relationships';

export function cellInput(value: string, previous: string | number | boolean | null) {
  if (value === '') return null;
  if (typeof previous === 'boolean') {
    if (!/^(TRUE|FALSE)$/i.test(value)) return unsupported();
    return value.toUpperCase() === 'TRUE';
  }
  if (
    typeof previous === 'number' ||
    (previous === null && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value))
  ) {
    if (
      !/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(value) ||
      !Number.isFinite(Number(value)) ||
      value.split(/[Ee]/)[0]!.replace(/[^\d]/g, '').replace(/^0+/, '').length > 15
    )
      return unsupported();
    return Number(value);
  }
  if (/_x[0-9a-f]{4}_/i.test(value)) return unsupported();
  xmlText(value);
  return value;
}

function coordinates(address: string) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(address);
  if (!match) return unsupported();
  const row = Number(match[2]);
  let col = 0;
  for (const char of match[1]!) col = col * 26 + char.charCodeAt(0) - 64;
  if (row > 1_048_576 || col > 16_384) return unsupported();
  return { address, row, col };
}

function cellName(row: number, col: number) {
  let prefix = '';
  for (let n = col; n; n = Math.floor((n - 1) / 26))
    prefix = String.fromCharCode(65 + ((n - 1) % 26)) + prefix;
  return prefix + row;
}

function contains(ref: string, row: number, col: number) {
  const [first, last, extra] = ref.split(':');
  if (extra) return unsupported();
  const a = coordinates(first!);
  const b = coordinates(last ?? first!);
  return row >= a.row && row <= b.row && col >= a.col && col <= b.col;
}

function namespace(node: XmlNode) {
  return node.tag.prefix ? node.tag.prefix + ':' : '';
}

function cellXml(
  prefix: string,
  address: string,
  value: string | number | boolean | null,
  style?: string,
) {
  const tag = prefix + 'c';
  const start = '<' + tag + ' r="' + address + '"' + (style ? ' s="' + style + '"' : '');
  if (value === null) return start + '/>';
  if (typeof value === 'string')
    return (
      start +
      ' t="inlineStr"><' +
      prefix +
      'is><' +
      prefix +
      't xml:space="preserve">' +
      xmlText(value) +
      '</' +
      prefix +
      't></' +
      prefix +
      'is></' +
      tag +
      '>'
    );
  const type = typeof value === 'boolean' ? 'b' : 'n';
  return (
    start +
    ' t="' +
    type +
    '"><' +
    prefix +
    'v>' +
    String(Number(value)) +
    '</' +
    prefix +
    'v></' +
    tag +
    '>'
  );
}

function previousValue(cell: XmlNode, shared: XmlNode[]) {
  const type = attr(cell, 't') ?? 'n';
  if (
    cell.children.some(({ tag }) => tag.uri !== sheetNs || !['v', 'is'].includes(tag.local)) ||
    cell.children.length > 1 ||
    Object.keys(cell.tag.attributes).some((key) => !['r', 's', 't'].includes(key))
  )
    return unsupported();
  const style = attr(cell, 's');
  if (style !== undefined && !/^\d{1,9}$/.test(style)) return unsupported();
  if (!cell.children.length) return null;
  if (type === 'inlineStr') {
    const inline = one(cell, 'is');
    if (inline.children.length !== 1) return unsupported();
    return one(inline, 't').text;
  }
  const value = one(cell, 'v').text;
  if (type === 's' && /^\d+$/.test(value)) {
    const item = shared[Number(value)];
    if (item?.children.length !== 1) return unsupported();
    return one(item, 't').text;
  }
  if (type === 'b' && /^[01]$/.test(value)) return value === '1';
  if (type === 'n' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return unsupported();
}

type CellEdit = DocumentEdit & ReturnType<typeof coordinates>;
function patchSheet(xml: string, root: XmlNode, edits: CellEdit[], shared: XmlNode[]) {
  if (root.tag.uri !== sheetNs || root.tag.local !== 'worksheet') return unsupported();
  const data = one(root, 'sheetData');
  const changes: Replacement[] = [];
  let formulas = false;
  const blocked = [
    ...children(root, 'mergeCells').flatMap((node) => children(node, 'mergeCell')),
    ...children(root, 'hyperlinks').flatMap((node) => children(node, 'hyperlink')),
  ].map((node) => attr(node, 'ref') ?? unsupported());
  const rows = new Map<number, XmlNode>();
  const cells = new Map<string, XmlNode>();
  for (const row of children(data, 'row')) {
    const number = Number(attr(row, 'r'));
    if (!Number.isSafeInteger(number) || number < 1 || rows.has(number)) return unsupported();
    rows.set(number, row);
    for (const cell of children(row, 'c')) {
      const position = coordinates(attr(cell, 'r') ?? unsupported());
      if (position.row !== number || cells.has(position.address)) return unsupported();
      cells.set(position.address, cell);
      const formula = children(cell, 'f')[0];
      if (!formula) continue;
      formulas = true;
      const ref = attr(formula, 'ref');
      if (ref && attr(formula, 't') !== 'shared') blocked.push(ref);
      // Excel recalculates the untouched formulas on open. A stale result would
      // otherwise be displayed as a valid value by other preview readers.
      for (const result of children(cell, 'v'))
        changes.push({ start: result.start, end: result.end, value: '' });
    }
  }
  if (
    edits.length &&
    (children(root, 'sheetProtection').length || children(root, 'dataValidations').length)
  )
    return unsupported();
  const pending = new Map<number, string[]>();
  for (const edit of edits.sort((a, b) => a.row - b.row || a.col - b.col)) {
    if (blocked.some((ref) => contains(ref, edit.row, edit.col))) return unsupported();
    const cell = cells.get(edit.address);
    const previous = cell ? previousValue(cell, shared) : null;
    if (
      (typeof previous === 'boolean' ? String(previous).toUpperCase() : String(previous ?? '')) !==
      edit.before
    )
      return unsupported();
    const value = cellInput(edit.value, previous);
    const row = rows.get(edit.row);
    const next = cellXml(namespace(row ?? data), edit.address, value, cell && attr(cell, 's'));
    if (cell) changes.push({ start: cell.start, end: cell.end, value: next });
    else if (row) {
      const following = children(row, 'c').find(
        (item) => coordinates(attr(item, 'r')!).col > edit.col,
      );
      const start = following?.start ?? row.close;
      if (row.tag.isSelfClosing) return unsupported();
      changes.push({ start, end: start, value: next });
    } else {
      const list = pending.get(edit.row) ?? [];
      list.push(next);
      pending.set(edit.row, list);
    }
  }
  const prefix = namespace(data);
  for (const [row, list] of pending) {
    const following = Array.from(rows).find(([number]) => number > row)?.[1];
    const start = following?.start ?? data.close;
    changes.push({
      start,
      end: start,
      value: '<' + prefix + 'row r="' + row + '">' + list.join('') + '</' + prefix + 'row>',
    });
  }
  if (pending.size && data.tag.isSelfClosing) {
    const rowsXml = changes
      .splice(0)
      .map((change) => change.value)
      .join('');
    changes.push({
      start: data.start,
      end: data.end,
      value:
        xml.slice(data.start, data.end).replace(/\s*\/>$/, '>') +
        rowsXml +
        '</' +
        data.tag.name +
        '>',
    });
  }
  const dimension = children(root, 'dimension')[0];
  if (dimension && edits.length) {
    const ref = attr(dimension, 'ref') ?? unsupported();
    if (edits.some(({ row, col }) => !contains(ref, row, col))) {
      const [a, b] = ref.split(':').map(coordinates);
      const first = { ...a! },
        last = { ...(b ?? a!) };
      for (const { row, col } of edits) {
        first.row = Math.min(first.row, row);
        first.col = Math.min(first.col, col);
        last.row = Math.max(last.row, row);
        last.col = Math.max(last.col, col);
      }
      const next = cellName(first.row, first.col) + ':' + cellName(last.row, last.col);
      changes.push({
        start: dimension.start,
        end: dimension.end,
        value: '<' + dimension.tag.name + ' ref="' + next + '"/>',
      });
    }
  }
  return { formulas, result: changes.length ? replaceXml(xml, changes) : undefined };
}

function recalculate(xml: string, root: XmlNode) {
  const calc = children(root, 'calcPr')[0];
  if (!calc) {
    const next = root.children.find(({ tag }) =>
      [
        'oleSize',
        'customWorkbookViews',
        'pivotCaches',
        'smartTagPr',
        'smartTagTypes',
        'webPublishing',
        'fileRecoveryPr',
        'webPublishObjects',
        'extLst',
      ].includes(tag.local),
    );
    const start = next?.start ?? root.close;
    return replaceXml(xml, [
      { start, end: start, value: '<' + namespace(root) + 'calcPr fullCalcOnLoad="1"/>' },
    ]);
  }
  const opening = xml.slice(calc.start, calc.content);
  const updated =
    attr(calc, 'fullCalcOnLoad') === undefined
      ? opening.replace(/(\s*\/?>)$/, ' fullCalcOnLoad="1"$1')
      : opening.replace(/(\sfullCalcOnLoad\s*=\s*)(["'])[^"']*\2/, '$1"1"');
  return replaceXml(xml, [{ start: calc.start, end: calc.content, value: updated }]);
}

export async function editSheets(zip: JSZip, edits: DocumentEdit[]) {
  const book = await part(zip, 'xl/workbook.xml');
  const links = await part(zip, 'xl/_rels/workbook.xml.rels');
  if (
    book.root.tag.uri !== sheetNs ||
    book.root.tag.local !== 'workbook' ||
    links.root.tag.uri !== packageNs ||
    children(book.root, 'workbookProtection').length
  )
    return unsupported();
  const shared = zip.file('xl/sharedStrings.xml')
    ? await part(zip, 'xl/sharedStrings.xml')
    : undefined;
  const strings = shared ? children(shared.root, 'si', sheetNs) : [];
  const sheets = children(one(book.root, 'sheets'), 'sheet');
  const rels = children(links.root, 'Relationship');
  const pending = new Map<string, CellEdit[]>();
  for (const edit of edits) {
    const match = /^\/([^/]+)\/([A-Z]+[0-9]+)$/.exec(edit.path);
    if (!match) return unsupported();
    const list = pending.get(match[1]!) ?? [];
    list.push({ ...edit, ...coordinates(match[2]!) });
    pending.set(match[1]!, list);
  }
  const visited = new Set<string>();
  let formulas = false;
  for (const sheet of sheets) {
    const name = attr(sheet, 'name') ?? unsupported();
    const id = Object.values(sheet.tag.attributes).find(
      (entry) => entry.uri === relations && entry.local === 'id',
    )?.value;
    const link = rels.filter((entry) => attr(entry, 'Id') === id);
    if (!id || link.length !== 1 || attr(link[0]!, 'TargetMode') === 'External')
      return unsupported();
    if (attr(link[0]!, 'Type') !== relations + '/worksheet') continue;
    const path = (attr(link[0]!, 'Target') ?? '').replace(/^\/xl\//, '');
    if (!/^worksheets\/[A-Za-z0-9_.-]+\.xml$/.test(path) || visited.has(path)) return unsupported();
    visited.add(path);
    const selected = pending.get(name) ?? [];
    if (selected.length && (attr(sheet, 'state') ?? 'visible') !== 'visible') return unsupported();
    const { xml, root } = await part(zip, 'xl/' + path);
    const changed = patchSheet(xml, root, selected, strings);
    if (changed.result) zip.file('xl/' + path, changed.result);
    formulas ||= changed.formulas;
    pending.delete(name);
  }
  if (pending.size) return unsupported();
  if (shared && attr(shared.root, 'count') !== undefined) {
    const { start, content } = shared.root;
    const opening = shared.xml.slice(start, content).replace(/\scount\s*=\s*(["'])\d+\1/, '');
    zip.file(
      'xl/sharedStrings.xml',
      replaceXml(shared.xml, [{ start, end: content, value: opening }]),
    );
  }
  if (formulas) zip.file('xl/workbook.xml', recalculate(book.xml, book.root));
}
