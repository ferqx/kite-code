import {
  isOfficeEditContext,
  type OfficeSelection,
  type OutputDraftFile,
} from './output-files-bridge';

export type ReferenceSource =
  | {
      kind: 'message';
      messageId: string;
      start: number;
      end: number;
      quote: string;
      before: string;
      after: string;
    }
  | { kind: 'output'; fileId: string; selection: OfficeSelection }
  | {
      kind: 'local';
      name: string;
      path?: string;
      sourceHash: string;
      selection: OfficeSelection;
      origin: { messageId: string; identity: string } & (
        | { kind: 'upload'; referenceId: string }
        | { kind: 'attachment'; fileIndex: number }
        | { kind: 'message'; path: string }
      );
    };
export type ContentReference = {
  after?: readonly string[];
  id: string;
  source: ReferenceSource;
  comment: string;
};
const string = (value: unknown, max: number) =>
  typeof value === 'string' && value.length <= max && !value.includes('\0');
const nonempty = (value: unknown, max: number) => string(value, max) && !!(value as string).trim();
const keys = (v: object, fields: string) =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === fields;
function validSource(s: ReferenceSource) {
  if (!s || typeof s !== 'object') return false;
  if (s.kind === 'message')
    return (
      keys(s, 'after,before,end,kind,messageId,quote,start') &&
      nonempty(s.messageId, 512) &&
      Number.isSafeInteger(s.start) &&
      s.start >= 0 &&
      Number.isSafeInteger(s.end) &&
      s.end > s.start &&
      typeof s.quote === 'string' &&
      !!s.quote.trim() &&
      !s.quote.includes('\0') &&
      string(s.before, 64) &&
      string(s.after, 64)
    );
  if (!s.selection) return false;
  if (s.kind === 'output')
    return (
      keys(s, 'fileId,kind,selection') &&
      nonempty(s.fileId, 64) &&
      isOfficeEditContext({ sourceHash: '0'.repeat(64), selection: s.selection })
    );
  if (
    s.kind !== 'local' ||
    !keys(
      s,
      s.path === undefined
        ? 'kind,name,origin,selection,sourceHash'
        : 'kind,name,origin,path,selection,sourceHash',
    ) ||
    !nonempty(s.name, 512) ||
    !isOfficeEditContext({ sourceHash: s.sourceHash, selection: s.selection })
  )
    return false;
  const o = s.origin;
  return (
    o &&
    nonempty(o.messageId, 512) &&
    nonempty(o.identity, 512) &&
    (o.kind === 'upload'
      ? keys(o, 'identity,kind,messageId,referenceId') &&
        nonempty(o.referenceId, 512) &&
        s.path === undefined
      : nonempty(s.path, 8192) &&
        (o.kind === 'attachment'
          ? keys(o, 'fileIndex,identity,kind,messageId') &&
            Number.isSafeInteger(o.fileIndex) &&
            o.fileIndex >= 0
          : o.kind === 'message' &&
            keys(o, 'identity,kind,messageId,path') &&
            nonempty(o.path, 8192)))
  );
}
export function readContentReferences(input: unknown): readonly ContentReference[] {
  if (input === undefined) return [];
  if (
    !Array.isArray(input) ||
    input.some(
      (r) =>
        !(
          keys(r, 'comment,id,source') ||
          (keys(r, 'after,comment,id,source') &&
            Array.isArray(r.after) &&
            r.after.every((id: unknown) => nonempty(id, 512)))
        ) ||
        !nonempty(r.id, 64) ||
        typeof r.comment !== 'string' ||
        r.comment.includes('\0') ||
        !validSource(r.source),
    ) ||
    new Set(input.map((r) => r.id)).size !== input.length
  )
    throw Error('content_reference_invalid');
  return input;
}
export function selectionDetails(s: OfficeSelection) {
  const attrs: Record<string, string | number> = {};
  let quote = '';
  switch (s.kind) {
    case 'word':
      if ('blocks' in s) {
        attrs.previewPage = s.page;
        quote = s.blocks.map((b) => b.text).join('\n');
        attrs.blocks = s.blocks.map((b) => b.path).join(' ');
      } else {
        attrs.start = `${s.start.path}:${s.start.offset}`;
        attrs.end = `${s.end.path}:${s.end.offset}`;
        quote = s.text;
      }
      break;
    case 'excel':
      attrs.sheet = s.sheet;
      if ('cells' in s) {
        attrs.range = s.range;
        quote = s.cells
          .map(
            (c) =>
              (s.cells.length > 1 ? `${c.address}\t` : '') +
              c.value +
              (c.formula ? `\t${c.formula}` : ''),
          )
          .join('\n');
      }
      break;
    case 'powerpoint':
      attrs.slide = s.slide;
      if (s.objectPath) attrs.object = s.objectPath;
      quote = s.text ?? '';
      break;
    case 'pdf':
      attrs.page = s.page;
      if (s.rects.length)
        attrs.renderedRects = s.rects.map((r) => [r.x, r.y, r.width, r.height].join(',')).join(' ');
      quote = s.text ?? '';
      break;
  }
  return { attrs, quote };
}
const escapeXml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\r', '&#13;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\t', '&#9;');
export function referenceBlock(
  attrs: Record<string, string | number>,
  quote: string,
  comment: string,
) {
  const attributes = Object.entries(attrs)
    .map(([key, value]) => `${key}="${escapeXml(String(value))}"`)
    .join(' ');
  return [
    `<reference ${attributes}>`,
    ...(quote ? [`  <quote>${escapeXml(quote)}</quote>`] : []),
    ...(comment.trim() ? [`  <comment>${escapeXml(comment)}</comment>`] : []),
    '</reference>',
  ].join('\n');
}
export function officeBlock(
  file: string,
  selection: OfficeSelection | undefined,
  comment: string,
  image?: number,
) {
  const { attrs, quote } = selection ? selectionDetails(selection) : { attrs: {}, quote: '' };
  return referenceBlock({ file, ...attrs, ...(image ? { image } : {}) }, quote, comment);
}
export function hasReferenceImage(source: ReferenceSource) {
  return (
    source.kind === 'local' && source.selection.kind === 'pdf' && source.selection.scope !== 'text'
  );
}
export function referenceImageCount(refs?: readonly ContentReference[]) {
  return refs?.filter((r) => hasReferenceImage(r.source)).length ?? 0;
}
export function projectReferences(
  content: string,
  files: readonly OutputDraftFile[],
  references?: readonly ContentReference[],
) {
  const refs = readContentReferences(references);
  const used = new Set<string>();
  let ordinal = 0;
  const blocks = refs.map(({ source: s, comment }) => {
    if (s.kind === 'message') return referenceBlock({ source: 'message' }, s.quote, comment);
    if (s.kind === 'local') {
      return officeBlock(
        s.path ?? s.name,
        s.selection,
        comment,
        hasReferenceImage(s) ? ++ordinal : undefined,
      );
    }
    const file = files.find((f) => f.id === s.fileId);
    if (!file?.context) throw Error('output_draft_mismatch');
    used.add(file.id);
    return officeBlock(file.name, s.selection, comment);
  });
  const legacy = files.filter((f) => f.context && !used.has(f.id));
  if (!blocks.length && !legacy.length) return content;

  for (const f of legacy) blocks.push(officeBlock(f.name, f.context?.selection, ''));
  return [...(content ? [content] : []), blocks.join('\n')].join('\n\n');
}
