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
  const mentions = [...new Set(labels)].sort((a, b) => b.length - a.length);
  for (let start = value.indexOf('@'); start !== -1; start = value.indexOf('@', start + 1)) {
    if (!inlineFileBoundary(value[start - 1], markdown)) continue;
    const label = mentions.find(
      (item) =>
        value.startsWith(item, start) && inlineFileBoundary(value[start + item.length], markdown),
    );
    if (!label) continue;
    const end = start + label.length;
    ranges.push({ start, end });
    start = end - 1;
  }
  return ranges;
}
