// Human-authored text and the serialized command have different budgets.
// Recognizing the wire format here grants no file access or history provenance.
export const inputEnvelopeBytes = 8 * 1024 * 1024;
const promptBytes = 1024 * 1024;
const encoder = new TextEncoder();
export function fitsPromptBudget(body: string, comments: readonly string[] = []) {
  let bytes = encoder.encode(body).length;
  for (const comment of comments) bytes += encoder.encode(comment).length;
  return bytes <= promptBytes;
}
const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#13': '\r',
  '#10': '\n',
  '#9': '\t',
};
export function fitsInputEnvelope(content: string) {
  const size = encoder.encode(content).length;
  if (size <= promptBytes) return true;
  if (size > inputEnvelopeBytes) return false;
  // Only the contiguous, line-delimited suffix produced by the reference writer
  // is context. Escaped quote text cannot introduce more lines or comments.
  let end = content.length;
  const notes = content.lastIndexOf('\n\n网页注释（历史快照上下文）\n');
  if (notes >= 0 && content.endsWith('\n```')) end = notes;
  const comments: string[] = [];
  let found = false;
  function takeLine() {
    const start = content.lastIndexOf('\n', end - 1) + 1;
    const line = content.slice(start, end);
    end = start - 1;
    return line;
  }
  while (end > 0 && content.endsWith('</reference>', end)) {
    if (takeLine() !== '</reference>') return false;
    let line = takeLine();
    if (line.startsWith('  <comment>') && line.endsWith('</comment>')) {
      comments.push(
        line
          .slice(11, -10)
          .replace(/&(amp|lt|gt|quot|#13|#10|#9);/g, (_, key: string) => entities[key]!),
      );
      line = takeLine();
    }
    if (line.startsWith('  <quote>') && line.endsWith('</quote>')) line = takeLine();
    if (!/^<reference (?:source="message"|file="[^"]*")(?: [a-zA-Z]+="[^"]*")*>$/.test(line))
      return false;
    found = true;
    if (end < 0 || content[end - 1] === '\n') break;
  }
  return (
    found &&
    (end < 0 || content[end - 1] === '\n') &&
    fitsPromptBudget(content.slice(0, Math.max(0, end - 1)), comments)
  );
}
