import { createHash } from 'node:crypto';
import type { ContentReference } from '../../src/content-references';
import { hasReferenceImage, referenceImageCount } from '../../src/content-references';
import type { PdfSelection } from '../../src/output-files-bridge';
import { LocalFilePreview } from '../local-file-preview';
import { localPdfRegionPixels } from '../local-preview-submit';
import { nativeText } from '../native-copy';
import type { PreviewRequestInputs } from './contracts';
import type { NativeCaller } from './core';

async function selectionImage(selection: PdfSelection, page: { data: string; totalPages: number }) {
  const bytes = Buffer.from(page.data, 'base64');
  if (
    selection.page > page.totalPages ||
    bytes.length > 8 * 1024 * 1024 ||
    bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
  )
    throw Error('preview_pdf_budget');
  if (selection.scope === 'page') return bytes;
  const { nativeImage } = await import('electron');
  const image = nativeImage.createFromBuffer(bytes);
  const crop = image.crop(localPdfRegionPixels(selection, image.getSize())).toPNG();
  if (!crop.length || crop.length > 16 * 1024 * 1024)
    throw Error('local_preview_selection_unavailable');
  return crop;
}

/** A stored locator cannot authorize a read. Reacquire the original message capability. */
export async function resolveReferenceInputs(
  caller: NativeCaller,
  generation: number,
  refs: readonly ContentReference[],
) {
  const uploads = [];
  const images: Buffer[] = [];
  const checked = new Set<string>();
  const lease = { generation, viewSelection: caller.selection, historyEpoch: caller.historyEpoch };
  for (const { source } of refs) {
    if (source.kind !== 'local') continue;
    const { origin } = source;
    const key = JSON.stringify([origin, source.sourceHash, source.path, source.name]);
    const pdf =
      hasReferenceImage(source) && source.selection.kind === 'pdf' ? source.selection : undefined;
    const duplicate = checked.has(key);
    if (duplicate && !pdf) continue;
    checked.add(key);
    const base = { ...lease, messageId: origin.messageId };
    if (origin.kind === 'upload') {
      const { preview } = caller.uploadedFilePreview({
        ...base,
        method: 'input.file.preview',
        referenceId: origin.referenceId,
      });
      if (preview.sourceIdentity !== origin.identity || preview.name !== source.name)
        throw Error('local_preview_changed');
      const upload = await preview.reference(source.sourceHash);
      if (!duplicate) uploads.push(upload);
      if (pdf)
        images.push(
          await selectionImage(pdf, await preview.renderPdf(pdf.page, AbortSignal.timeout(30000))),
        );
      continue;
    }
    const attachment =
      origin.kind === 'attachment'
        ? caller.localInputFilePreview(
            { ...base, method: 'input.file.preview', fileIndex: origin.fileIndex },
            origin.fileIndex,
          )
        : undefined;
    const file = await LocalFilePreview.create(
      attachment?.authorize ??
        (async (consume) => {
          if (origin.kind !== 'message') throw Error('local_preview_changed');
          await caller.openMessageFile(
            { ...base, method: 'messageFile.open', editor: 'auto', path: origin.path },
            async (_editor, path) => consume(path),
          );
        }),
      () => {
        caller.messagePreviewScope(generation, lease);
        attachment?.check();
      },
    );
    try {
      if (file.sourceIdentity !== origin.identity) throw Error('local_preview_changed');
      const verified = await file.reference(source.sourceHash);
      if (pdf) {
        const page = await file.renderPdf(
          pdf.page,
          AbortSignal.timeout(30000),
          async (bytes, hash, page, signal) => {
            if (hash !== source.sourceHash) throw Error('local_preview_changed');
            return caller.renderLocalPreviewPdf(generation, bytes, hash, page, signal);
          },
        );
        images.push(await selectionImage(pdf, page));
      }
      if (verified.path !== source.path || verified.name !== source.name)
        throw Error('local_preview_changed');
    } finally {
      file.release();
    }
  }
  return { uploads, images };
}

export function previewUploadId(commandId: string, hash: string, name: string) {
  return createHash('sha256').update(`preview-upload:${commandId}:${hash}:${name}`).digest('hex');
}
export async function publishReferenceInputs(
  caller: NativeCaller,
  generation: number,
  storeId: string,
  sessionId: string,
  commandId: string,
  refs: readonly ContentReference[] | undefined,
  imageCount: number,
  previewInputs?: PreviewRequestInputs,
) {
  const files = [],
    images = [];
  if (imageCount + referenceImageCount(refs) > 10) throw Error('input_image_limit');
  const { uploads, images: pdfImages } = await resolveReferenceInputs(
    caller,
    generation,
    refs ?? [],
  );
  if (previewInputs?.image) pdfImages.push(previewInputs.image);
  if (pdfImages.reduce((sum, b) => sum + b.length, 0) > 64 * 1024 * 1024)
    throw Error('input_image_total_limit');
  for (const [index, bytes] of pdfImages.entries()) {
    const id = createHash('sha256')
      .update(index ? `${commandId}:${index}` : commandId)
      .digest('hex');
    const image = await caller.client.uploadInputImage(sessionId, {
      expectedStoreId: storeId,
      id: `local-pdf-${id}`,
      name: nativeText('pdfSelectionImage'),
      mediaType: 'image/png',
      data: bytes.toString('base64'),
    });
    images.push(image);
  }
  if (previewInputs?.upload) uploads.push(previewInputs.upload);
  for (const upload of uploads) {
    // Input imports are bound to one command. Create a fresh reference to the
    // already verified bytes, then use the normal working-copy preparation.
    const id = previewUploadId(commandId, upload.sourceHash, upload.name);
    const file = await caller.client.uploadInputFile(
      sessionId,
      {
        expectedStoreId: storeId,
        id,
        name: upload.name,
        mediaType: upload.mediaType,
        size: upload.size,
        hash: upload.sourceHash,
      },
      await upload.read(),
    );
    files.push(file);
  }

  return { files, images };
}
