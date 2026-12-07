import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentError, type AgentRuntime, type OutputFileTarget } from '@kite-ai/agent';
import { readCachedPdf } from '@kite-ai/agent/files';
import { filePreviewHeaderType, pdfPreviewMediaType } from '@kite-ai/trajectory';

/** UI-only page rendering. It resolves the exact delivery before reading, never model tools. */
export function createOutputPreviews(
  runtime: AgentRuntime,
  profilePath: string,
  subjectId: string,
) {
  let snapshots = 0;
  return {
    async renderPdfSnapshot(
      input: {
        expectedStoreId: string;
        sessionId: string;
        sourceHash: string;
        page: number;
      } & ({ data: string } | { refId: string }),
      signal: AbortSignal,
    ) {
      signal.throwIfAborted();
      if ((await runtime.getMetadata()).storeId !== input.expectedStoreId)
        throw new AgentError('store_identity_mismatch');
      const originalSession = await runtime.getSession(input.sessionId);
      if (!originalSession || originalSession.deletedAt) throw new AgentError('session_not_found');
      if (snapshots >= 2) throw new AgentError('output_preview_busy');
      snapshots++;
      let temporary: string | undefined;
      try {
        signal.throwIfAborted();
        let bytes: Buffer;
        if ('refId' in input) {
          const read = await runtime.readArtifactStream({
            expectedStoreId: input.expectedStoreId,
            sessionId: input.sessionId,
            subjectId,
            refId: input.refId,
            scope: { kind: 'session', id: input.sessionId },
            signal,
          });
          if (
            read.reference.hash !== input.sourceHash ||
            BigInt(read.reference.size) > 256n * 1024n * 1024n
          )
            throw new AgentError('output_preview_snapshot_invalid');
          bytes = Buffer.allocUnsafe(Number(read.reference.size));
          let offset = 0;
          for await (const chunk of read.content) {
            signal.throwIfAborted();
            if (offset + chunk.byteLength > bytes.length)
              throw new AgentError('output_preview_snapshot_invalid');
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
          }
          if (offset !== bytes.length || filePreviewHeaderType(bytes) !== pdfPreviewMediaType)
            throw new AgentError('output_preview_snapshot_invalid');
        } else {
          bytes = Buffer.from(input.data, 'base64');
          if (
            bytes.length > 64 * 1024 * 1024 ||
            bytes.toString('base64') !== input.data ||
            createHash('sha256').update(bytes).digest('hex') !== input.sourceHash
          )
            throw new AgentError('output_preview_snapshot_invalid');
          temporary = await mkdtemp(join(await realpath(tmpdir()), 'kite-pdf-snapshot-'));
        }
        const result = await readCachedPdf(
          bytes,
          { pages: String(input.page), mode: 'image', textLayer: true },
          {
            profilePath: temporary ?? profilePath,
            storeId: input.expectedStoreId,
            sourceHash: input.sourceHash,
          },
          signal,
        );
        signal.throwIfAborted();
        const session = await runtime.getSession(input.sessionId);
        if (!session || session.deletedAt) throw new AgentError('session_not_found');
        const image = result.pages[0];
        if (!image?.image || image.number !== input.page)
          throw new AgentError('output_preview_failed');
        return {
          page: input.page,
          totalPages: result.totalPages,
          mediaType: 'image/png' as const,
          data: Buffer.from(image.image).toString('base64'),
          ...(image.textLayer ? { textLayer: image.textLayer } : {}),
        };
      } finally {
        snapshots--;
        if (temporary) await rm(temporary, { recursive: true, force: true });
      }
    },
    async renderPdfPage(target: OutputFileTarget, page: number, signal: AbortSignal) {
      const record = await runtime.resolveOutputFile({
        expectedStoreId: target.storeId,
        sessionId: target.sessionId,
        subjectId,
        target,
      });
      if (BigInt(record.size) > 256n * 1024n * 1024n)
        throw new AgentError('output_preview_unsupported');
      const read = await runtime.readArtifact({
        expectedStoreId: target.storeId,
        sessionId: record.reference.sessionId,
        subjectId,
        refId: record.reference.id,
        scope: record.reference.scope,
        signal,
      });
      if (filePreviewHeaderType(read.content) !== pdfPreviewMediaType)
        throw new AgentError('output_preview_unsupported');
      const result = await readCachedPdf(
        read.content,
        { pages: String(page), mode: 'image', textLayer: true },
        { profilePath, storeId: target.storeId, sourceHash: record.reference.hash },
        signal,
      );
      const image = result.pages[0];
      if (!image?.image || image.number !== page) throw new AgentError('output_preview_failed');
      return {
        page,
        totalPages: result.totalPages,
        mediaType: 'image/png' as const,
        data: Buffer.from(image.image).toString('base64'),
        ...(image.textLayer ? { textLayer: image.textLayer } : {}),
      };
    },
  };
}
