import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { AgentRuntime } from '@kite-ai/agent';
import type { JobContext } from '@kite-ai/agent/extensions';
import { type DocumentScope, localDocument, prefixes } from './document-origin';

export function sessionDocumentRequest(command: string) {
  const prefix = prefixes.find((value) => command.trim().startsWith(value));
  if (!prefix) return;
  const match =
    /^(history|checkout) --input (['"]?)(latest|[a-f0-9]{64})\2(?: --mode (latest|archived|specific))?$/.exec(
      command.trim().slice(prefix.length),
    );
  if (!match || (match[1] === 'checkout' && match[3] === 'latest')) return;
  if (match[1] === 'history' && match[4]) return;
  return { kind: match[1]!, id: match[3]!, ...(match[4] ? { mode: match[4] } : {}) };
}

/** Resolve only the requested resource within the original host-owned Job scope. */
export async function prepareSessionDocument(
  runtime: Pick<
    AgentRuntime,
    'queryOutputFiles' | 'resolveOutputFile' | 'readArtifactStream' | 'getExecution' | 'getRun'
  >,
  context: JobContext,
  scope: DocumentScope,
  temp: string,
  request: NonNullable<ReturnType<typeof sessionDocumentRequest>>,
) {
  const { signal, sessionId } = context;
  const check = () => signal.throwIfAborted();
  const source = { expectedStoreId: scope.expectedStoreId, subjectId: scope.subjectId, sessionId };
  let selector = request.id;
  let beforeKey: string | undefined;
  const metadata = join(temp, 'session-document.json');
  do {
    signal.throwIfAborted();
    const page = await runtime.queryOutputFiles({
      ...source,
      limit: 20,
      beforeKey,
      includeContentHash: true,
    });
    check();
    const entries = page.items.filter(
      (item) =>
        item.sessionId === sessionId &&
        item.storeId === source.expectedStoreId &&
        item.locator.kind === 'delivery',
    );
    if (request.kind === 'history' && selector === 'latest') {
      check();
      await writeFile(
        metadata,
        JSON.stringify({
          items: entries.map(({ name, fileId, publishedAt, contentHash, size }) => ({
            name,
            fileId,
            publishedAt,
            contentHash,
            size,
          })),
          next: page.nextCursor ? entries.at(-1)?.fileId : undefined,
        }),
        { flag: 'wx', mode: 0o600, signal },
      );
      return;
    }
    const item = entries.find((entry) => entry.fileId === selector);
    if (item && request.kind === 'history') {
      selector = 'latest';
      if (!page.nextCursor) break;
    } else if (item) {
      const record = await runtime.resolveOutputFile({ ...source, target: item });
      check();
      const ref = record.reference;
      if (
        ref.sessionId !== sessionId ||
        ref.storeId !== scope.expectedStoreId ||
        ref.subjectId !== scope.subjectId ||
        ref.scope.kind !== 'session' ||
        ref.scope.id !== sessionId ||
        record.fileId !== item.fileId ||
        ref.hash !== item.contentHash ||
        ref.size !== item.size ||
        !/^[0-9]+$/.test(ref.size) ||
        BigInt(ref.size) > 256n * 1024n * 1024n
      )
        throw Error('session_document_mismatch');
      const local =
        !request.mode || request.mode === 'latest'
          ? await localDocument(runtime, scope, sessionId, record, signal)
          : undefined;
      let bytes = local?.bytes;
      if (!bytes) {
        const stream = await runtime.readArtifactStream({
          ...source,
          scope: ref.scope,
          refId: ref.id,
          signal,
        });
        // Verify all bytes before exposing a file.
        check();
        const buffer = Buffer.alloc(Number(ref.size));
        const hash = createHash('sha256');
        let count = 0;
        for await (const chunk of stream.content) {
          signal.throwIfAborted();
          if (count + chunk.byteLength > buffer.length) throw Error('session_document_mismatch');
          buffer.set(chunk, count);
          count += chunk.byteLength;
          hash.update(chunk);
        }
        if (count !== buffer.length || hash.digest('hex') !== ref.hash)
          throw Error('session_document_mismatch');
        bytes = buffer;
      }
      check();

      await writeFile(join(temp, 'session-document.bin'), bytes, {
        flag: 'wx',
        mode: 0o600,
        signal,
      });
      const extension = extname(item.name);
      const draft = `version-${item.fileId}${/^\.[a-z0-9]{1,12}$/i.test(extension) ? extension : '.bin'}`;
      check();
      await writeFile(
        metadata,
        JSON.stringify({
          fileId: item.fileId,
          name: item.name,
          sha256: local?.hash ?? ref.hash,
          baseHash: local?.hash ?? ref.hash,
          archivedHash: ref.hash,
          source: local?.bytes ? 'workspace' : 'archive',
          modifiedSinceDelivery: local?.bytes ? local.hash !== ref.hash : undefined,
          localMissing: local?.hash === null,
          draft,
        }),
        { flag: 'wx', mode: 0o600, signal },
      );
      return;
    }
    beforeKey = page.nextCursor;
  } while (beforeKey);
  throw Error('session_document_not_found');
}
