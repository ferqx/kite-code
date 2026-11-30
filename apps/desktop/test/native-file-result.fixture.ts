import { strict as assert } from 'node:assert';

/** Verify the model saw a whole-file read with the original editable file reference. */
export function assertNativeFileRead(content: string, expectedPath: string): void {
  const [header = '', reference = '', ...receipt] = content.split('\n');
  assert.ok(header.startsWith(`Read ${JSON.stringify(expectedPath)}; from_line=1; `), header);
  assert.ok(header.endsWith('next_line=null; complete file.'), header);
  assert.match(reference, /^base_ref="file\.[A-Za-z0-9_-]+"$/);
  if (receipt[0]?.startsWith('execution_id: ')) receipt.shift();
  const size = /^Content \((\d+) UTF-8 bytes; starts on next line\):$/.exec(receipt.shift() ?? '');
  assert.ok(size, 'whole-file read must declare its full byte length');
  assert.equal(Buffer.byteLength(receipt.join('\n')), Number(size[1]));
}
