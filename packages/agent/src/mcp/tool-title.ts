import { stripVTControlCharacters } from 'node:util';

/** Remote display text only. Never use this to select or authorize a tool. */
export function mcpToolTitle(descriptor: { title?: unknown; annotations?: unknown }) {
  const annotations = descriptor.annotations;
  const legacy =
    annotations && typeof annotations === 'object' && 'title' in annotations
      ? annotations.title
      : undefined;
  for (const value of [descriptor.title, legacy]) {
    if (typeof value !== 'string') continue;
    const clean = stripVTControlCharacters(value)
      .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim();
    if (!clean || /[<>]/u.test(clean)) continue;
    const points = [...clean];
    return points.length > 256 ? points.slice(0, 256).join('') + '…' : clean;
  }
  return undefined;
}
