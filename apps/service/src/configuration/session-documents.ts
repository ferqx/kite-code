import { createHash } from 'node:crypto';
import { open, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import type { JobContext } from '@kite-ai/agent/extensions';
import type { ShellOutputCollection } from '@kite-ai/agent/jobs/shell';

import {
  type DocumentScope,
  documentOrigin,
  localDocument,
  prefixes,
  verifyProjectRevision,
  writeDocumentBases,
} from './document-origin';

/** Bind the exact checkout snapshot to one approved producer before allocating its output. */
export function createDocumentOutputCollection(
  options: Omit<DocumentScope, 'bases'> & {
    runtime: () => AgentRuntime | undefined | null;
    documentBases: Map<string, DocumentScope['bases']>;
  },
): ShellOutputCollection {
  const { workspace, subjectId, expectedStoreId, protectedPaths, documentBases } = options;
  return {
    async prepare(context, identity, script, operation) {
      const publication = operation?.kind === 'scratch' ? undefined : operation;
      const runtime = options.runtime();
      if (!runtime) throw new AgentError('execution_scope_unavailable');
      if (publication?.kind === 'stage')
        await verifyProjectRevision(
          runtime,
          context.executionId,
          workspace,
          publication.source,
          context.signal,
        );
      let documentBasesForPublish: string[] | undefined;
      const scratch = operation?.kind === 'scratch' ? operation : undefined;
      const invocation = scratch ? scratch.invocation : script;
      const request = invocation ? sessionDocumentRequest(invocation) : undefined;
      if (scratch && request) await scratch.verify();
      if (script) {
        const key = JSON.stringify([context.sessionId, workspace]);
        let bases = documentBases.get(key);
        if (!bases) {
          bases = new Map();
          documentBases.set(key, bases);
        }
        const scope = { workspace, subjectId, expectedStoreId, protectedPaths, bases };
        if (request)
          await prepareSessionDocument(runtime, context, scope, identity.canonical, request);
        if (!scratch) {
          const paths = await writeDocumentBases(scope, identity.canonical);
          if (publication?.kind === 'publish' && paths.length) documentBasesForPublish = paths;
        }
      }
      const origin =
        script || publication
          ? await documentOrigin(script ?? '', workspace, publication, {
              storeId: expectedStoreId,
              sessionId: context.sessionId,
            })
          : undefined;
      const allocation = await runtime.prepareOutputCollection(context, identity);
      return {
        ...allocation,
        ...(request && { privateInputs: true }),
        ...(origin && { documentOrigin: origin }),
        ...(documentBasesForPublish && { documentBasesForPublish }),
      };
    },
  };
}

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

/** Only the exact approved request can materialize a previous delivery for this Job. */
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
    const entries = page.items.filter(
      (item) =>
        item.sessionId === sessionId &&
        item.storeId === source.expectedStoreId &&
        item.locator.kind === 'delivery',
    );
    if (request.kind === 'history' && selector === 'latest') {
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
      const ref = record.reference;
      if (
        ref.sessionId !== sessionId ||
        ref.storeId !== scope.expectedStoreId ||
        ref.subjectId !== scope.subjectId ||
        ref.scope.kind !== 'session' ||
        ref.scope.id !== sessionId ||
        record.fileId !== request.id ||
        ref.hash !== item.contentHash ||
        ref.size !== item.size ||
        BigInt(ref.size) > 256n * 1024n * 1024n
      )
        throw Error('session_document_mismatch');
      const local =
        !request.mode || request.mode === 'latest'
          ? await localDocument(runtime, scope, sessionId, record, signal)
          : undefined;
      const target = join(temp, 'session-document.bin');
      if (local?.bytes) await writeFile(target, local.bytes, { flag: 'wx', mode: 0o600, signal });
      else {
        const stream = await runtime.readArtifactStream({
          ...source,
          scope: ref.scope,
          refId: ref.id,
          signal,
        });
        const file = await open(target, 'wx', 0o600);
        const hash = createHash('sha256');
        let count = 0;
        try {
          for await (const chunk of stream.content) {
            signal.throwIfAborted();
            count += chunk.byteLength;
            if (count > Number(ref.size)) throw Error('session_document_mismatch');
            hash.update(chunk);
            await file.writeFile(chunk);
          }
          if (count !== Number(ref.size) || hash.digest('hex') !== ref.hash)
            throw Error('session_document_mismatch');
        } finally {
          await file.close();
        }
      }
      const extension = extname(item.name);
      const draft = `version-${item.fileId}${/^\.[a-z0-9]{1,12}$/i.test(extension) ? extension : '.bin'}`;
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
