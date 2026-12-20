export type StreamBlock = { start: number; text: string };

/** Split only at independent top-level blocks. Lists, references, headings,
 * math, HTML and other context-sensitive syntax stay in one document. */
export function streamingMarkdownBlocks(
  text: string,
  previous?: readonly StreamBlock[],
): StreamBlock[] {
  const blocks = previous?.slice(0, -1) ?? [];
  let start = previous?.at(-1)?.start ?? 0;
  // Cap component count even for machine-generated streams of tiny paragraphs.
  while (blocks.length < 128) {
    const boundary = text.indexOf('\n\n', start);
    if (boundary < 0) break;
    const block = text.slice(start, boundary);
    // A plain paragraph cannot consume a following block across a blank line.
    // Inline formatting is local unless it can refer to a later definition.
    if (!block || /[[<$\r]|^(?:[\s#>*+_~|=-]|\d+[.)]\s|`{3})/m.test(block)) break;
    let next = boundary + 2;
    while (text[next] === '\n') next++;
    if (next >= text.length) break;
    blocks.push({ start, text: block });
    start = next;
  }
  blocks.push({ start, text: text.slice(start) });
  return blocks;
}
