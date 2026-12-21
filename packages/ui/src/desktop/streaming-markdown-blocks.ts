import { parseDesktopMarkdown } from './markdown-parser';

export type StreamBlock = { start: number; text: string; structuredPrefix?: boolean };

const contextual = /[[<$\r]|^(?:[\s#>*+_~|=-]|\d+[.)]\s|`{3})/m;

// Accept only the same independent prose on initial split and later appends.
// Lists and quotes can contain nested headings with document-wide slugs.
function contextualTail(text: string) {
  return contextual.test(text.replace(/\n{2,}/g, '\n'));
}

// A long answer may begin with headings, tables and closed code fences. Verify
// the split with the actual parser: a blank line inside a fence is not enough.
function structuredOpening(text: string) {
  if (text.length < 65536) return;
  const match = /\n\n(?=[\p{L}\p{N}][^\n]{8191})/u.exec(text);
  if (!match || match.index > 65536) return;
  const start = match.index + 2;
  if (contextualTail(text.slice(start))) return;
  const tree = parseDesktopMarkdown(text.slice(0, start) + 'x') as {
    children?: { type: string; position?: { start: { offset?: number } } }[];
  };
  const last = tree.children?.at(-1);
  if (last?.type === 'paragraph' && last.position?.start.offset === start) return start;
  return undefined;
}

/** Keep context-sensitive syntax together. Batch tiny paragraphs after the
 * initial blocks so the active parse stays bounded without a fixed block cap. */
export function streamingMarkdownBlocks(
  text: string,
  previous?: readonly StreamBlock[],
): StreamBlock[] {
  const blocks = previous?.slice(0, -1) ?? [];
  let start = previous?.at(-1)?.start ?? 0;
  if (blocks[0]?.structuredPrefix) {
    // A later reference or heading can depend on the initial slug/definition table.
    if (contextualTail(text.slice(start))) return [{ start: 0, text }];
  } else if (!start && contextual.test(text.slice(0, 256))) {
    const offset = structuredOpening(text);
    if (offset) {
      blocks.push({ start: 0, text: text.slice(0, offset - 2), structuredPrefix: true });
      start = offset;
    }
  }
  let cursor = start;
  for (;;) {
    const boundary = text.indexOf('\n\n', cursor);
    if (boundary < 0) break;
    const paragraph = text.slice(cursor, boundary);
    if (!paragraph || contextual.test(paragraph)) break;
    let next = boundary + 2;
    while (text[next] === '\n') next++;
    if (next >= text.length) break;
    if (blocks.length < 64 || boundary - start >= 4096) {
      blocks.push({ start, text: text.slice(start, boundary) });
      start = next;
    }
    cursor = next;
  }
  blocks.push({ start, text: text.slice(start) });
  return blocks;
}
