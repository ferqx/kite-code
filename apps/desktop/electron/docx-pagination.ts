// Relevant fields of the pinned docx-preview model. Keep the renderer's original
// formatting, numbering and source markers on every fragment.
type Section = {
  type?: string;
  pageSize?: { width?: string; height?: string; orientation?: string };
};
export type WordBlock = {
  type: string;
  children?: WordBlock[];
  className?: string;
  text?: string;
  fieldRun?: boolean;
  cssStyle?: Record<string, string>;
  break?: string;
  styleName?: string;
  pageBreakBefore?: boolean;
  sectionProps?: Section;
  props?: Section;
};
export type WordStyle = {
  id?: string;
  basedOn?: string;
  paragraphProps?: { pageBreakBefore?: boolean };
};

type Boundary = 'page' | 'lastRenderedPageBreak';
const containers = new Set(['run', 'hyperlink', 'smartTag', 'inserted']);

// A break can occur anywhere in a run, including inside a hyperlink. Splitting
// only at the run index moves text preceding a terminal break to the next page.
function* inlineParts(nodes: WordBlock[]): Generator<WordBlock | Boundary> {
  for (const node of nodes) {
    if (
      node.type === 'break' &&
      (node.break === 'page' || node.break === 'lastRenderedPageBreak')
    ) {
      yield node.break;
    } else if (node.children?.length && containers.has(node.type)) {
      let children: WordBlock[] = [];
      for (const part of inlineParts(node.children)) {
        if (typeof part !== 'string') {
          children.push(part);
          continue;
        }
        if (children.length) yield { ...node, children };
        yield part;
        children = [];
      }
      if (children.length) yield { ...node, children };
    } else {
      yield node;
    }
  }
}

const nonPrinting = new Set([
  'bookmarkStart',
  'bookmarkEnd',
  'commentRangeStart',
  'commentRangeEnd',
  'commentReference',
  'deleted',
  'deletedText',
  'instruction',
  'complexField',
]);

function hasContent(node: WordBlock): boolean {
  if (node.fieldRun || nonPrinting.has(node.type)) return false;
  if (containers.has(node.type)) return !!node.children?.some(hasContent);
  return node.type !== 'text' || node.text !== '';
}

// A bookmark between two break hints belongs to the following text. Keep trailing
// metadata with the last fragment without manufacturing an empty paragraph.
function paragraphParts(children: WordBlock[]) {
  const parts: (WordBlock[] | Boundary)[] = [];
  let fragment: WordBlock[] = [];
  let last: WordBlock[] | undefined;
  let visible = false;
  for (const part of inlineParts(children)) {
    if (typeof part !== 'string') {
      fragment.push(part);
      visible ||= hasContent(part);
      continue;
    }
    if (visible) {
      last = fragment;
      parts.push(fragment);
      fragment = [];
      visible = false;
    }
    parts.push(part);
  }
  if (visible || !parts.length) parts.push(fragment);
  else if (last) for (const node of fragment) last.push(node);
  return parts;
}

function breakStyles(styles: WordStyle[]) {
  const byId = new Map(styles.map((style) => [style.id, style]));
  const values = new Map<string, boolean>();
  // Resolve inheritance once before rendering, including an explicit false override.
  for (const style of styles) {
    if (!style.id || values.has(style.id)) continue;
    const chain = new Set<string>();
    let id: string | undefined = style.id;
    let value = false;
    while (id && !chain.has(id)) {
      const entry = byId.get(id);
      const flag = values.get(id) ?? entry?.paragraphProps?.pageBreakBefore;
      chain.add(id);
      if (flag !== undefined) {
        value = flag;
        break;
      }
      id = entry?.basedOn;
    }
    for (const key of chain) values.set(key, value);
  }
  for (const style of styles) {
    if (style.paragraphProps) delete style.paragraphProps.pageBreakBefore;
  }
  return values;
}

function startsPage(previous: Section, next: Section) {
  if (next.type !== 'continuous' && next.type !== 'nextColumn') return true;
  const a = previous.pageSize,
    b = next.pageSize;
  return !!a && !!b && (a.width !== b.width || a.height !== b.height);
}

/** Normalize the parsed body, never the file. The renderer recognizes one
 * terminal page break per paragraph and distributes section properties backwards. */
export function normalizeWordPages(body: WordBlock, styles: WordStyle[] = []) {
  const blocks = body.children ?? [];
  const before = breakStyles(styles);
  const endSection = new Set<WordBlock>();
  let section = body.props ?? {};
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!;
    if (!block.sectionProps) continue;
    if (i + 1 < blocks.length && startsPage(block.sectionProps, section)) endSection.add(block);
    section = block.sectionProps;
  }

  const result: WordBlock[] = [];
  let pageStart = 0;
  // A saved or paragraph boundary only starts a page when more content follows.
  // A manual break is authoritative, even if it deliberately creates a blank page.
  let pending = false;
  function append(block: WordBlock) {
    if (pending && result.length > pageStart) endPage();
    pending = false;
    result.push(block);
  }
  function endPage() {
    pending = false;
    let tail = result.at(-1);
    if (result.length === pageStart || tail?.type !== 'paragraph') {
      tail = { type: 'paragraph', children: [], cssStyle: { display: 'none' } };
      result.push(tail);
    }
    tail.children ??= [];
    tail.children.push({ type: 'run', children: [{ type: 'break', break: 'page' }] });
    pageStart = result.length;
  }

  for (const block of blocks) {
    if (block.type !== 'paragraph') {
      append(block);
      continue;
    }
    const { pageBreakBefore, sectionProps, children = [], ...paragraph } = block;
    if (pageBreakBefore ?? (block.styleName && before.get(block.styleName))) pending = true;
    let continuation = false;
    for (const part of paragraphParts(children)) {
      if (part === 'page') endPage();
      else if (part === 'lastRenderedPageBreak') pending = true;
      else {
        const fragment = { ...paragraph, children: part };
        // Keep the renderer's list indentation, including numbering inherited from styles.
        if (continuation)
          fragment.className = [paragraph.className, 'kite-word-continuation']
            .filter(Boolean)
            .join(' ');
        append(fragment);
        continuation = true;
      }
    }
    if (sectionProps) {
      const tail = result.at(-1);
      if (tail?.type === 'paragraph') tail.sectionProps = sectionProps;
      if (endSection.has(block)) pending = true;
    }
  }
  body.children = result;
}

/** Fit whole body blocks within each rendered page in their original
 * order. Measure once after fonts and images settle, before applying zoom.
 * Moving (not cloning) the original nodes preserves selections and offsets. */
export function splitOverflowingPage(wrapper: HTMLElement) {
  const page = wrapper.firstElementChild as HTMLElement;
  const body = page.querySelector(':scope > article.page-body');
  if (!body || page.childElementCount !== 1 || body.childElementCount < 2) return [wrapper];
  const view = page.ownerDocument.defaultView!;
  const style = view.getComputedStyle(page);
  const height = Number.parseFloat(style.minHeight);
  if (!(height > 0) || page.offsetHeight <= height + 1) return [wrapper];
  const available =
    height - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom);
  if (!(available > 0) || view.getComputedStyle(body).columnCount !== 'auto') return [wrapper];

  const groups: Element[][] = [];
  let top: number | undefined;
  let group: Element[] = [];
  for (const block of body.children) {
    const rect = block.getBoundingClientRect();
    if (rect.height > 0) {
      // Interior gaps are already in the measured positions. On a new page,
      // the first and last margins both count against the printable height.
      const margins = view.getComputedStyle(block);
      const bottom = rect.bottom + (Number.parseFloat(margins.marginBottom) || 0);
      if (top !== undefined && bottom - top > available + 1) {
        groups.push(group);
        group = [];
        top = undefined;
      }
      top ??= rect.top - (Number.parseFloat(margins.marginTop) || 0);
    }
    group.push(block);
  }
  if (!groups.length) return [wrapper];
  groups.push(group);

  const wrappers = [wrapper];
  const batch = page.ownerDocument.createDocumentFragment();
  for (const blocks of groups.slice(1)) {
    const next = wrapper.cloneNode(false) as HTMLElement;
    const surface = page.cloneNode(false);
    const article = body.cloneNode(false) as HTMLElement;
    for (const block of blocks) article.append(block);
    surface.appendChild(article);
    next.append(surface);
    batch.append(next);
    wrappers.push(next);
  }
  wrapper.after(batch);
  return wrappers;
}
