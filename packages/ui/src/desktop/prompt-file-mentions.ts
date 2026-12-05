/** The reserved ID namespace preserves how a file entered the draft without a new file type. */
const mentionPrefix = 'mention-';
export const inlineFileId = () => mentionPrefix + crypto.randomUUID();
export const isInlineFileId = (id: string) =>
  /^mention-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id);
export function inlineFileText(path: string) {
  return /^[\p{L}\p{M}\p{N}._/-]+$/u.test(path) ? `@${path}` : `@${JSON.stringify(path)}`;
}

export type InlineFileRange = { start: number; end: number };
export const inlineFileBoundary = (char?: string, markdown = false) =>
  char === undefined ||
  (markdown && /[*_~]/u.test(char)) ||
  /[\s，。；：！？（【、,!?;:)）\]】]/u.test(char);

export function inlineFileRanges(
  value: string,
  labels: readonly string[],
  markdown = false,
): InlineFileRange[] {
  if (!labels.length) return [];
  const ranges: InlineFileRange[] = [];
  const mentions = [...new Set(labels.filter((label) => label.startsWith('@')))].sort(
    (a, b) => b.length - a.length,
  );
  for (let start = value.indexOf('@'); start !== -1; start = value.indexOf('@', start + 1)) {
    if (!inlineFileBoundary(value[start - 1], markdown)) continue;
    const matched: InlineFileRange[] = [];
    let next = start;
    // A chain must begin and end at a normal boundary, with every link registered.
    while (value[next] === '@') {
      const label = mentions.find((item) => {
        const following = value[next + item.length];
        return (
          value.startsWith(item, next) &&
          (following === '@' || inlineFileBoundary(following, markdown))
        );
      });
      if (!label) break;
      const end = next + label.length;
      matched.push({ start: next, end });
      next = end;
      if (inlineFileBoundary(value[next], markdown)) {
        for (const range of matched) ranges.push(range);
        start = next - 1;
        break;
      }
    }
  }
  return ranges;
}

export function referencePaddingEdges(
  value: string,
  ranges: readonly InlineFileRange[],
  index: number,
) {
  const { start, end } = ranges[index]!;
  const previous = ranges[index - 1];
  const next = ranges[index + 1];
  const flags: string[] = [];
  const mark = (side: 'start' | 'end', gap: string) => {
    if (!gap) flags.push(`joined-${side}`);
    else if (!gap.trim()) flags.push(`spaced-${side}`);
  };
  if (previous) mark('start', value.slice(previous.end, start));
  if (next) mark('end', value.slice(end, next.start));
  return flags.join(' ') || undefined;
}

export function inlineReferenceLabels(value: string, labels: readonly string[], markdown = false) {
  return new Set(
    inlineFileRanges(value, labels, markdown).map(({ start, end }) => value.slice(start, end)),
  );
}
