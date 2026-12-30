import { stripVTControlCharacters } from 'node:util';

/** Remote display text only. Never use this to select or authorize a tool. */
export function mcpToolTitle(descriptor: { title?: unknown; annotations?: unknown }) {
  const value = descriptor.title;
  if (typeof value !== 'string') return;
  const clean = stripVTControlCharacters(value)
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!clean || /[<>]/u.test(clean)) return;
  const points = [...clean];
  return points.length > 256 ? points.slice(0, 256).join('') + '…' : clean;
}
