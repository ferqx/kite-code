// Locate a complete span in the unchanged user entry. A counted heading
// delimits N physical lines, including the final LF if present. Neither the
// heading nor a sentence about line endings can supply missing characters.
const heading =
  /(?:(?:正文|内容|文本)(?:为|如下|是)?|(?:以下|如下|下面)[ \t]*([一二两三四五六七八九十]|[1-9]\d?)[ \t]*行(?:[，,][^：:\r\n。！？；;]{1,80})?|\b(?:exact (?:text|content)|following (?:text|content|lines)))(?:[ \t]*[（(][^()（）\n]{1,40}[）)])?[ \t]*[：:][ \t]*\n/giu;
const separator = /^(?:---|===)$/gm;

export function userLineBlock(text: string) {
  if (text.length > 32768) return null;
  const markers = text.matchAll(heading);
  const first = markers.next().value;
  if (!first) return;
  // A malformed or competing heading cannot fall back to a partial bare span.
  if (!markers.next().done || text.includes('\r')) return null;
  let start = first.index + first[0].length;
  let end = text.length;
  const edges = text.slice(start).matchAll(separator);
  const open = edges.next().value;
  if (open) {
    const close = edges.next().value;
    if (!close || open.index !== 0 || open[0] !== close[0] || !edges.next().done) return null;
    end = start + close.index;
    if (!/^\n?$/.test(text.slice(end + close[0].length))) return null;
    start += open[0].length + 1;
  }
  const count = first[1];
  if (count) {
    const lines = Number(count) || '零一二三四五六七八九十'.indexOf(count.replace('两', '二'));
    let cursor = start;
    for (let i = 0; i < lines; i++) {
      if (cursor >= end) return null;
      const lf = text.indexOf('\n', cursor);
      cursor = lf < 0 ? end : lf + 1;
    }
    if (open && cursor !== end) return null;
    end = cursor;
  }
  if (end - start > 4097 || start >= end) return null;
  return { start, end };
}
