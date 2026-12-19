import type { NativeImageDisplayResult } from '../src/native-image-display-bridge';
import { imageDisplayDocument } from './image-display-document';
import { nativeText } from './native-copy';
import { previewDocument } from './static-file-preview';

const route = /^tiff-([1-9]\d{0,2})\.(html|webp)$/;

/** TIFF navigation is confined to pages of one previously verified snapshot. */
export function createTiffFilePreview(
  first: NativeImageDisplayResult,
  signal: AbortSignal,
  render: (page: number, signal: AbortSignal) => Promise<NativeImageDisplayResult>,
) {
  if (first.page?.index !== 1) throw Error('native_image_display_output_invalid');
  const count = first.page.count;
  const cache = new Map([[1, first]]);
  let reading: AbortController | undefined;
  const parse = (path: string) => {
    const match = route.exec(path);
    const page = Number(match?.[1]);
    if (!match || page > count) return undefined;
    if (match[2] === 'webp' && !cache.has(page)) return undefined;
    return { page, image: match[2] === 'webp' };
  };
  const navigation = (page: number, className: string) => {
    const link = (target: number, title: string) =>
      target < 1 || target > count
        ? `<span aria-disabled="true">${title}</span>`
        : `<a href="tiff-${target}.html">${title}</a>`;
    return `<nav class="${className}" aria-label="${nativeText('tiffNavigation')}">${link(page - 1, nativeText('previousPage'))}${link(page + 1, nativeText('nextPage'))}<span>${nativeText('page', { n: page + ' / ' + count })}</span></nav>`;
  };
  return {
    initial: 'tiff-1.html',
    allows: (path: string) => !!parse(path),
    allowsNavigation: (path: string) => parse(path)?.image === false,
    async read(path: string, request: AbortSignal) {
      const target = parse(path);
      if (!target) throw Error('preview_format_unavailable');
      signal.throwIfAborted();
      request.throwIfAborted();
      const { page } = target;
      if (target.image) return { bytes: cache.get(page)!.bytes };
      reading?.abort();
      const owner = new AbortController();
      reading = owner;
      const work = AbortSignal.any([signal, request, owner.signal]);
      try {
        const image = cache.get(page) ?? (await render(page, work));
        work.throwIfAborted();
        if (image.page?.index !== page || image.page.count !== count)
          throw Error('native_image_display_output_invalid');
        cache.delete(page);
        cache.set(page, image);
        if (cache.size > 2) cache.delete(cache.keys().next().value!);
        return {
          html: imageDisplayDocument(image, false, {
            navigation: navigation(page, 'image-document-navigation'),
            overview: `tiff-${page}.webp`,
            allowRegions: false,
          }),
        };
      } catch (error) {
        if (work.aborted) throw error;
        return {
          html: previewDocument(
            navigation(page, 'preview-pages') +
              `<p role="status">${nativeText('couldNotPreviewPage')}<a href="tiff-${page}.html">${nativeText('retry')}</a></p>`,
          ),
        };
      } finally {
        if (reading === owner) reading = undefined;
      }
    },
  };
}
