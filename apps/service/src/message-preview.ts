import { createHash } from 'node:crypto';

export function deferredHistoryText<T extends { content: string; outputBody?: unknown }>(
  message: T,
) {
  const bytes = Buffer.byteLength(message.content);
  if (message.outputBody || bytes <= 64 * 1024) return message;
  let preview = message.content.slice(0, 2048);
  if (/[\uD800-\uDBFF]$/.test(preview)) preview = preview.slice(0, -1);
  return {
    ...message,
    content: preview,
    deferredText: {
      bytes: String(bytes),
      sha256: createHash('sha256').update(message.content).digest('hex'),
    },
  };
}
