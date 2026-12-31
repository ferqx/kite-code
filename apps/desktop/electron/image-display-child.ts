import { freemem } from 'node:os';
import { svgPreviewMediaType } from '@kite-ai/trajectory';
import sharp, { type SharpOptions } from 'sharp';
import {
  isNativeImageDisplayMediaType,
  isNativeImageDisplayPageIndex,
  isNativeImageDisplayRegion,
  nativeGifAnimationEdge,
  nativeGifAnimationFrameLimit,
  nativeGifAnimationPixelLimit,
  nativeImageDisplayDimensionLimit,
  nativeImageDisplayOutputByteLimit,
  nativeImageDisplayRegionFits,
} from '../src/native-image-display-bridge';
import { readBitmap } from './bitmap-display';
import { readHeic } from './heic-display';
import {
  imageDisplayContainer,
  imageDisplayWebpDimensions,
  isImageDisplayCodecEdge,
} from './image-display-format';
import { readSvgSource, renderSvgTextBoxes } from './svg-text-boxes';

// One-shot, byte-only codec. No file/URL inputs or application credentials.
// Sequential reads and resize do not guarantee bounded libvips RSS: PNG may fully decode.
sharp.cache(false);
sharp.concurrency(1);
// The IPC channel is liveness only: Main never accepts messages from this codec.
// Main crash/forced exit closes it, so a stuck decode does not become an orphan.
process.on('disconnect', () => process.exit(1));
process.channel?.unref();
async function main() {
  const mediaType = process.argv[2],
    edge = Number(process.argv[3]),
    expectedSize = Number(process.argv[4]),
    page = Number(process.argv[6] ?? 1);
  if (!isNativeImageDisplayMediaType(mediaType) || !isImageDisplayCodecEdge(edge))
    throw Error('native_image_display_invalid');
  if (!isNativeImageDisplayPageIndex(page) || (page !== 1 && mediaType !== 'image/tiff'))
    throw Error('native_image_display_invalid');
  const region: unknown = process.argv[5] ? JSON.parse(process.argv[5]) : null;
  const animateGif = process.argv[7] === 'gif-animation';
  if (
    animateGif &&
    (mediaType !== 'image/gif' || edge !== nativeGifAnimationEdge || region !== null)
  )
    throw Error('native_image_display_invalid');
  if (region !== null && (!isNativeImageDisplayRegion(region) || edge > 2048))
    throw Error('native_image_display_invalid');
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 1)
    throw Error('native_image_display_invalid');
  let size = 0;
  let input = Buffer.allocUnsafe(Math.min(expectedSize, 1024 * 1024));
  for await (const value of process.stdin) {
    const part = value as Buffer;
    if (size + part.byteLength > expectedSize) throw Error('native_image_display_invalid');
    if (size + part.length > input.length) {
      const next = Buffer.allocUnsafe(
        Math.min(expectedSize, Math.max(size + part.length, input.length * 2)),
      );
      input.copy(next, 0, 0, size);
      input = next;
    }
    input.set(part, size);
    size += part.byteLength;
  }
  if (size !== expectedSize) throw Error('native_image_display_invalid');
  const format = imageDisplayContainer(input);
  if (mediaType !== (format === 'svg' ? svgPreviewMediaType : `image/${format}`))
    throw Error('native_image_display_format_unsupported');
  if (format === 'svg') {
    const svg = readSvgSource(input);
    if (!svg) throw Error('native_image_display_format_unsupported');
    // Passing bytes to librsvg provides no base file for resolving external resources.
    input = Buffer.from(renderSvgTextBoxes(svg));
  }
  const bitmap = format === 'bmp' ? readBitmap(input, edge, region) : undefined;
  const raw = bitmap
    ? { ...bitmap, premultiplied: false }
    : format === 'heic'
      ? await readHeic(input)
      : undefined;
  const options: SharpOptions = {
    failOn: 'warning' as const,
    // JPEG supports decoder-side shrinking. Interlaced PNG and tiled TIFF may
    // still need the entire surface even when sequential reads are requested.
    limitInputPixels:
      (format === 'jpeg' && !region) || raw
        ? false
        : Math.max(1, Math.floor((process.availableMemory?.() ?? freemem()) / 4)),
    pages: 1,
    sequentialRead: true,
    ...(format === 'tiff' ? { page: page - 1 } : {}),
    ...(raw
      ? {
          raw: {
            width: raw.width,
            height: raw.height,
            channels: 4,
            premultiplied: raw.premultiplied,
          },
        }
      : {}),
  };
  const image = () => sharp(raw?.data ?? input, options);
  const source = await image().metadata();
  const pageCount = format === 'tiff' ? (source.pages ?? 1) : undefined;
  if (pageCount !== undefined && (!isNativeImageDisplayPageIndex(pageCount) || page > pageCount))
    throw Error('native_image_display_format_unsupported');
  const width = bitmap?.sourceWidth ?? source.width!,
    height = bitmap?.sourceHeight ?? source.pageHeight ?? source.height!;
  if (
    (format === 'avif'
      ? source.format !== 'heif' || source.compression !== 'av1'
      : source.format !== (raw ? 'raw' : format)) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > nativeImageDisplayDimensionLimit ||
    height > nativeImageDisplayDimensionLimit ||
    !Number.isSafeInteger(width * height)
  )
    throw Error('native_image_display_dimensions_exceeded');
  const sourceWidth = (source.orientation ?? 1) >= 5 ? height : width;
  const sourceHeight = (source.orientation ?? 1) >= 5 ? width : height;
  if (region !== null && !nativeImageDisplayRegionFits(region, sourceWidth, sourceHeight))
    throw Error('native_image_display_invalid');
  const frames = source.pages ?? 1;
  const animated = pageCount === undefined && frames > 1;
  if (
    animateGif &&
    (!animated ||
      frames > nativeGifAnimationFrameLimit ||
      width * height * frames > nativeGifAnimationPixelLimit)
  )
    throw Error('native_image_display_dimensions_exceeded');
  let dimension: number = edge;
  for (let attempt = 0; attempt < 3; attempt++) {
    let pipeline = animateGif ? sharp(input, { ...options, pages: -1 }) : image().rotate();
    if (region !== null && !bitmap) pipeline = pipeline.extract(region);
    const { data, info } = await pipeline
      .resize({ width: dimension, height: dimension, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90, alphaQuality: 100, effort: 3 })
      .toBuffer({ resolveWithObject: true });
    if (data.length > nativeImageDisplayOutputByteLimit) {
      dimension = Math.max(
        1,
        Math.floor(dimension * Math.sqrt(nativeImageDisplayOutputByteLimit / data.length) * 0.9),
      );
      continue;
    }
    const header = Buffer.from(
      JSON.stringify({
        mimeType: 'image/webp',
        width: info.width,
        height: animateGif ? imageDisplayWebpDimensions(data).height : info.height,
        sourceWidth,
        sourceHeight,
        animated,
        frame: animateGif ? 'animated' : animated ? 'first' : 'static',
        ...(pageCount === undefined ? {} : { page: { index: page, count: pageCount } }),
        ...(region === null ? {} : { region }),
      }),
    );
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    await new Promise<void>((resolve, reject) =>
      process.stdout.write(Buffer.concat([length, header, data]), (error) =>
        error ? reject(error) : resolve(),
      ),
    );
    return;
  }
  throw Error('native_image_display_output_invalid');
}
main().catch((error) => {
  const message = error instanceof Error ? error.message : '';
  const code =
    /^native_image_display_(?:invalid|format_unsupported|source_too_large|dimensions_exceeded|output_invalid)$/.test(
      message,
    )
      ? message
      : 'native_image_display_decode_failed';
  process.stderr.write(code);
  process.exitCode = 1;
});
