/** Remove only final line endings; draft bytes and Markdown whitespace stay intact. */
export function promptTextForSend(content: string): string {
  return content.replace(/[\r\n]+$/u, '');
}

/** Mirror the saved fallback title while the first input is still being submitted. */
export function firstInputDisplayTitle(content: string): string {
  let title = '';
  let characters = 0;
  for (const [part] of content.trimStart().matchAll(/\s+|\S/gu)) {
    if (characters++ === 10) break;
    title += /\s/u.test(part) ? ' ' : part;
  }
  return title.trimEnd() || '新会话';
}
