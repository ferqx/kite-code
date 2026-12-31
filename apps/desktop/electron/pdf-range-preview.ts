import { createPdfTextLayer } from '@kite-ai/trajectory';
import { getDocument, PDFDataRangeTransport } from 'pdfjs-dist';
import 'pdfjs-dist/build/pdf.worker.mjs';

// The isolated frame can fetch just this document, never a filesystem path.
async function preparePdf(size: number) {
  class Source extends PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number) {
      void fetch(new URL('document.pdf', location.href), {
        credentials: 'omit',
        headers: { Range: `bytes=${begin}-${end - 1}` },
      })
        .then(async (response) => {
          if (response.status !== 206) throw Error('preview_integrity_failed');
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length !== end - begin) throw Error('preview_integrity_failed');
          this.onDataRange(begin, bytes);
        })
        .catch(() => task.destroy());
    }
  }
  const task = getDocument({
    range: new Source(size, null),
    disableStream: true,
    disableAutoFetch: true,
    useWorkerFetch: false,
    cMapUrl: new URL('cmaps/', location.href).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('standard_fonts/', location.href).href,
    wasmUrl: new URL('wasm/', location.href).href,
    useSystemFonts: true,
    isOffscreenCanvasSupported: false,
  });
  task.onPassword = () => {
    void task.destroy();
  };
  const pdf = await task.promise;
  Object.assign(globalThis, {
    async renderPdf(pageNumber: number) {
      const page = await pdf.getPage(pageNumber);
      const canvas = document.createElement('canvas');
      try {
        const unit = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: Math.min(1.5, 2048 / Math.max(unit.width, unit.height)),
        });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        const textLayer = await page
          .getTextContent()
          .then((content) => createPdfTextLayer(content, viewport))
          .catch(() => undefined);
        return { data: canvas.toDataURL().split(',')[1], totalPages: pdf.numPages, textLayer };
      } finally {
        canvas.width = 0;
        page.cleanup();
      }
    },
  });
  return pdf.numPages;
}
Object.assign(globalThis, { preparePdf });
