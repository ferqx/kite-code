import { filePreimageId } from '@kite-ai/agent/files';
import type { AgentClient } from '@kite-ai/client';
import { structuredPatch } from 'diff';
import type { NativeFileChangeDetail } from '../src/file-changes-bridge';
import type { nativeFileReceiptFacts } from './file-changes';

type Facts = ReturnType<typeof nativeFileReceiptFacts>;

export async function turnFileDiff(
  client: Pick<AgentClient, 'readArtifact'>,
  storeId: string,
  signal: AbortSignal,
  chain: Facts[],
): Promise<NonNullable<NativeFileChangeDetail['turn']>> {
  const first = chain[0],
    last = chain.at(-1);
  const end = last?.snapshot;
  if (
    !first?.snapshot ||
    !end ||
    !first.path ||
    chain.some((fact, index) => {
      const previous = chain[index - 1];
      return (
        !fact.snapshot ||
        fact.path !== first.path ||
        fact.before === undefined ||
        fact.snapshot.sessionId !== end.sessionId ||
        fact.snapshot.storeId !== end.storeId ||
        (previous && previous.after !== fact.before?.identity)
      );
    })
  )
    return { status: 'incomplete' };
  const start = first.before;
  if (start?.hash === end.hash) return { status: 'unchanged' };
  if (Number(end.size) > 1048576 || Number(start?.size) > 1048576) return { status: 'large' };
  async function read(
    ref: NonNullable<Facts['snapshot']>,
    original?: NonNullable<Facts['before']>,
  ) {
    if (!ref.storeId) throw Error('file_change_identity_mismatch');
    const id = original ? await filePreimageId(ref.storeId, ref.sessionId, ref.scope.id) : ref.id;
    const { content } = await client.readArtifact(
      ref.sessionId,
      { expectedStoreId: storeId, refId: id, scope: ref.scope },
      {
        signal,
        expectedReference: original
          ? {
              storeId: ref.storeId,
              hash: original.hash,
              size: original.size,
              mediaType: 'application/octet-stream',
            }
          : ref,
      },
    );
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
  }
  const before = start ? await read(first.snapshot, start) : '';
  const after = await read(end);
  signal.throwIfAborted();
  // Limit tokenization as well as Myers search. A MiB of empty lines can otherwise
  // allocate a million tokens before the library checks its deadline.
  for (const text of [before, after]) {
    let count = 0;
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
      if (++count > 40000) return { status: 'large' };
    }
  }
  const patch = structuredPatch('a', 'b', before, after, undefined, undefined, {
    context: 3,
    timeout: 60,
    maxEditLength: 12000,
  });
  if (!patch) return { status: 'large' };
  let added = 0,
    removed = 0;
  const lines: string[] = [];
  for (const h of patch.hunks) {
    lines.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`);
    for (const line of h.lines) {
      if (line.startsWith('+')) added++;
      if (line.startsWith('-')) removed++;
      lines.push(line);
    }
  }
  let size = 0;
  const preview: string[] = [];
  for (const line of lines) {
    size += Buffer.byteLength(line) + 1;
    if (preview.length >= 12 || size > 65536 || line.length > 2048) break;
    preview.push(line);
  }
  return {
    status: 'changed',
    created: !start,
    added,
    removed,
    text: preview.join('\n'),
    truncated: preview.length < lines.length,
  };
}
