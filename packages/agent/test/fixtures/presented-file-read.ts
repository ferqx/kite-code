/** Decode the model-visible Files read contract independently of its formatter. */
export function presentedFileRead(content: string) {
  const lines = content.split('\n');
  const header =
    /^Read (".*"); from_line=(\d+); lines=(none|\d+-\d+)\/(\d+); next_line=(null|\d+); (complete file|selected window only)\.$/.exec(
      lines[0] ?? '',
    );
  const reference = lines[1]?.startsWith('evidence_ref=') ? 1 : 0;
  let contentHeader = 2 + reference;
  if (/^execution_id: "e\.[uhs][A-Za-z0-9_-]+"$/.test(lines[contentHeader] ?? '')) contentHeader++;
  const size = /^Content \((\d+) UTF-8 bytes; starts on next line\):$/.exec(
    lines[contentHeader] ?? '',
  );
  if (!header || !size || !lines[1 + reference]?.startsWith('base_ref=')) return;
  try {
    const text = lines.slice(contentHeader + 1).join('\n');
    if (Buffer.byteLength(text) !== Number(size[1])) return;
    return {
      path: JSON.parse(header[1]!) as string,
      baseRef: JSON.parse(lines[1 + reference]!.slice('base_ref='.length)) as string,
      content: text,
    };
  } catch {
    return;
  }
}
