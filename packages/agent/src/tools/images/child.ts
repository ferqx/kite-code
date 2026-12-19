import sharp from 'sharp';
import { AgentError } from '../../storage/types';
import {
  type ImageContainerFacts,
  imageContainer,
  imageInputBytes,
  imageInputDimension,
  imageInputPixels,
  imageOutputBytes,
  imageOutputDimension,
  type LocalImageMediaType,
} from './format';

// This fixed one-shot program accepts only bytes. No user path, URL, code, or provider state.
sharp.cache(false);
sharp.concurrency(1);
// The sealed host chooses this mode. No Tool input can supply child arguments.
const keepFormat = process.argv[2] === '--kite-view-image-format';

async function writeImage(
  data: Buffer,
  metadata: Record<string, string | number | boolean | null>,
) {
  const header = Buffer.from(JSON.stringify({ ...metadata, size: data.length }));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  await new Promise<void>((resolve, reject) =>
    process.stdout.write(Buffer.concat([length, header, data]), (error) =>
      error ? reject(error) : resolve(),
    ),
  );
}

async function main() {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const value of process.stdin) {
    const part = Buffer.from(value);
    size += part.length;
    if (size > imageInputBytes) throw new AgentError('image_input_too_large');
    chunks.push(part);
  }
  const input = Buffer.concat(chunks, size);
  chunks.length = 0;
  const animation: ImageContainerFacts | undefined = keepFormat ? {} : undefined;
  const format = imageContainer(input, animation);
  // This PNG decoder may expose the fallback still only, not every APNG frame.
  if (animation?.apng) throw new AgentError('image_animation_unsupported');
  if (animation?.width !== undefined && animation.height !== undefined) {
    const { width, height, frames = 1 } = animation;
    if (
      width < 1 ||
      height < 1 ||
      width > imageInputDimension ||
      height > imageInputDimension ||
      width * height * frames > imageInputPixels
    )
      throw new AgentError('image_dimensions_exceeded');
  }
  const options = {
    failOn: 'warning' as const,
    limitInputPixels: imageInputPixels,
    pages: 1,
    sequentialRead: true,
  };
  const source = await sharp(input, options).metadata();
  const width = source.width!,
    height = source.pageHeight ?? source.height!;
  if (
    source.format !== format ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > imageInputDimension ||
    height > imageInputDimension ||
    width * height > imageInputPixels
  )
    throw new AgentError('image_dimensions_exceeded');
  const metadata = {
    sourceFormat: format,
    sourceWidth: width,
    sourceHeight: height,
    orientationApplied: source.orientation ?? 1,
    frame: 0,
    animated: (source.pages ?? 1) > 1,
  };
  if (keepFormat) {
    const mediaType: LocalImageMediaType = `image/${format}`;
    if (input.length > imageOutputBytes) throw new AgentError('image_output_too_large');
    if (
      animation?.width !== undefined &&
      (animation.width !== width || animation.height !== height)
    )
      throw new AgentError('image_decode_failed');
    const frames = source.pages ?? 1;
    if (
      !Number.isSafeInteger(frames) ||
      frames < 1 ||
      (format === 'gif' || animation?.webpAnimated ? frames !== animation?.frames : frames !== 1)
    )
      throw new AgentError('image_animation_unsupported');
    if (frames > Math.floor(imageInputPixels / (width * height)))
      throw new AgentError('image_dimensions_exceeded');
    // Materialize every bounded frame in the codec child to validate actual compressed pixels.
    // The returned payload is the original input, not this decoded verification buffer.
    const { info: decoded } = await sharp(input, { ...options, pages: frames > 1 ? -1 : 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (decoded.width !== width || decoded.height !== height * frames)
      throw new AgentError('image_animation_unsupported');
    await writeImage(input, {
      ...metadata,
      width,
      height,
      mediaType,
      orientationApplied: 1,
      sourceOrientation: source.orientation ?? 1,
      frame: null,
      frameCount: frames,
      resized: false,
      originalBytes: true,
    });
    return;
  }

  // Legacy normalized PNG consumer (e.g. generated-image verification).
  const orientedWidth = (source.orientation ?? 1) >= 5 ? height : width;
  const orientedHeight = (source.orientation ?? 1) >= 5 ? width : height;
  let dimension = imageOutputDimension;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, info } = await sharp(input, options)
      .rotate()
      .resize({ width: dimension, height: dimension, fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 3 })
      .toBuffer({ resolveWithObject: true });
    if (data.length > imageOutputBytes) {
      dimension = Math.max(
        1,
        Math.floor(dimension * Math.sqrt(imageOutputBytes / data.length) * 0.9),
      );
      continue;
    }
    await writeImage(data, {
      ...metadata,
      width: info.width,
      height: info.height,
      resized: info.width !== orientedWidth || info.height !== orientedHeight,
      mediaType: 'image/png',
    });
    return;
  }
  throw new AgentError('image_output_too_large');
}
try {
  await main();
} catch (error) {
  // Native diagnostics can contain internal details; only a closed public code leaves the child.
  const code = error instanceof AgentError ? error.code : 'image_decode_failed';
  process.stderr.write(code);
  process.exitCode = 1;
}
