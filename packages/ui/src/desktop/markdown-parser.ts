import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { type Processor, unified } from 'unified';

export type DesktopMarkdownTree = ReturnType<NonNullable<Processor['parser']>>;
const fixedProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkCjkFriendly)
  .use(remarkMath)
  .freeze();
/** Pure fixed syntax only; safe in a Worker without React, DOM, files or host authority. */
export const parseDesktopMarkdown = (text: string): DesktopMarkdownTree =>
  parseLongProse(text, (source) => fixedProcessor.parse(source));

// GFM probes all text for inline links. Tokenize a single ordinary word for
// long, independent literal paragraphs. Only accept a top-level text match
// and restore exact UTF-16 source positions before any renderer sees the tree.
type MarkdownNode = DesktopMarkdownTree & {
  children?: MarkdownNode[];
  value?: string;
  url?: string;
};

/** GFM bare HTTP literals otherwise consume Chinese punctuation and prose
 * after the address. Preserve explicit Markdown links and escaped URL content. */
function separateCjkAutolinks(tree: MarkdownNode, source: string): MarkdownNode {
  const pending = [tree];
  while (pending.length) {
    const parent = pending.pop()!;
    const children = parent.children;
    if (!children) continue;
    for (let i = 0; i < children.length; i++) {
      const node = children[i]!;
      const pos = node.position;
      const text = node.children?.[0];
      const url = node.url;
      if (
        node.type !== 'link' ||
        !url ||
        !/^https?:\/\//i.test(url) ||
        node.children?.length !== 1 ||
        text?.type !== 'text' ||
        text.value !== url ||
        !pos ||
        pos.start.offset === undefined ||
        pos.end.offset === undefined ||
        pos.start.line !== pos.end.line ||
        source.slice(pos.start.offset, pos.end.offset) !== url
      ) {
        if (node.children) pending.push(node);
        continue;
      }
      const end = url.search(/[，。；：！？、]/u);
      if (end < 0) continue;
      const address = url.slice(0, end);
      try {
        new URL(address);
      } catch {
        continue;
      }
      const split = {
        line: pos.start.line,
        column: pos.start.column + end,
        offset: pos.start.offset + end,
      };
      const suffix: MarkdownNode = {
        type: 'text',
        value: url.slice(end),
        position: { start: split, end: pos.end },
      };
      node.url = address;
      node.position = { start: pos.start, end: split };
      text.value = address;
      text.position = { start: pos.start, end: split };
      children.splice(i + 1, 0, suffix);
      i++;
    }
  }
  return tree;
}

export function parseLongProse(text: string, parse: (source: string) => DesktopMarkdownTree) {
  return separateCjkAutolinks(parseLongLiteralProse(text, parse), text);
}
function parseLongLiteralProse(text: string, parse: (source: string) => DesktopMarkdownTree) {
  if (text.length < 8192 || text.includes('\r')) return parse(text);
  const literals = new Map<number, string>();
  const shifts: { offset: number; total: number; size: number; line?: number }[] = [];
  let total = 0;
  const compact = text.replace(/^[^\n]+$/gm, (line: string, index: number) => {
    if (
      line.length < 8192 ||
      (index && text.slice(index - 2, index) !== '\n\n') ||
      (index + line.length < text.length && !text.startsWith('\n\n', index + line.length)) ||
      !/^[\p{Letter}\p{Number}][\p{Letter}\p{Number} .·，。！？]+$/u.test(line) ||
      /www\./i.test(line)
    )
      return line;
    const value = line.trimEnd();
    const offset = index - total;
    literals.set(offset, value);
    const size = value.length - 1;
    total += size;
    shifts.push({ offset, total, size });
    return `x${line.slice(value.length)}`;
  });
  if (!literals.size) return parse(text);
  const tree: MarkdownNode = parse(compact);
  let matched = 0;
  for (const block of tree.children ?? []) {
    const offset = block.position?.start.offset;
    if (offset === undefined || !literals.has(offset)) continue;
    const plain = block.children?.[0];
    if (
      block.type !== 'paragraph' ||
      block.children?.length !== 1 ||
      plain?.type !== 'text' ||
      plain.value !== 'x' ||
      plain.position?.start.offset !== offset ||
      plain.position.end.offset !== offset + 1 ||
      shifts[matched]?.offset !== offset
    )
      return parse(text);
    shifts[matched++]!.line = plain.position.start.line;
    plain.value = literals.get(offset)!;
  }
  if (matched !== literals.size) return parse(text);
  const stack = [tree];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.children) for (const child of node.children) stack.push(child);
    const pos = node.position;
    if (!pos) continue;
    for (const key of ['start', 'end'] as const) {
      const point = pos[key];
      if (point.offset === undefined) return parse(text);
      let lo = 0,
        hi = shifts.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (shifts[mid]!.offset < point.offset) lo = mid + 1;
        else hi = mid;
      }
      const shift = shifts[lo - 1];
      if (shift)
        pos[key] = {
          line: point.line,
          column: point.column + (point.line === shift.line ? shift.size : 0),
          offset: point.offset + shift.total,
        };
    }
  }
  return tree;
}
