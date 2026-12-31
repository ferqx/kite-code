import { AgentError } from '../../storage/types';

export function fileReadRange(input: { offset?: unknown; limit?: unknown }) {
  const { offset = 1, limit = 200 } = input;
  if (
    typeof offset !== 'number' ||
    !Number.isSafeInteger(offset) ||
    offset < 1 ||
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < 1
  )
    throw new AgentError('file_read_range_invalid');
  return { offset, limit };
}

/** Count physical lines across decoded chunks. Retain only text inside the requested window. */
export function createTextWindow(range?: { offset: number; limit?: number }) {
  const parts: string[] = [];
  const last = range?.limit === undefined ? Infinity : range.offset - 1 + range.limit;
  let line = 1;
  let totalLines = 0;
  function accept(text: string) {
    if (!text.length) return;
    if (!range) {
      parts.push(text);
      return;
    }
    let from = 0;
    while (from < text.length) {
      const newline = text.indexOf('\n', from);
      const end = newline === -1 ? text.length : newline + 1;
      if (line >= range.offset && line <= last) parts.push(text.slice(from, end));
      totalLines = line;
      if (newline === -1) break;
      line++;
      from = end;
    }
  }
  function finish() {
    const content = parts.join('');
    if (!range) return { content };
    return {
      content,
      selection: {
        fromLine: range.offset,
        toLine: range.offset > totalLines ? null : Math.min(last, totalLines),
        totalLines,
        nextOffset: last < totalLines ? last + 1 : null,
      },
    };
  }
  return { accept, finish };
}

export function selectTextWindow(text: string, range: { offset: number; limit: number }) {
  const window = createTextWindow(range);
  window.accept(text);
  return window.finish();
}
