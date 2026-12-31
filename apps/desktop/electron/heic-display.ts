import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { freemem } from 'node:os';
import { dirname, join } from 'node:path';
import { nativeImageDisplayDimensionLimit } from '../src/native-image-display-bridge';

declare const __KITE_LIBHEIF_SHA256__: string;
type Pixels = { data: Uint8ClampedArray; width: number; height: number };
type HeifImage = {
  is_primary(): boolean;
  is_premultiplied_alpha(): boolean;
  get_width(): number;
  get_height(): number;
  display(output: Pixels, done: (pixels: Pixels | null) => void): void;
};

export async function readHeic(bytes: Uint8Array) {
  const codec = join(dirname(process.argv[1]!), 'assets', 'libheif.cjs');
  if (
    typeof __KITE_LIBHEIF_SHA256__ === 'undefined' ||
    createHash('sha256').update(readFileSync(codec)).digest('hex') !== __KITE_LIBHEIF_SHA256__
  )
    throw Error('native_image_display_decode_failed');
  const load = require('libheif-js/libheif-wasm/libheif-bundle.js') as () => Promise<{
    HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] };
  }>;
  // This process returns binary frames on stdout. libheif's convenience API logs
  // parse failures there, so suppress those messages for this one request.
  const log = console.log;
  console.log = () => {};
  try {
    const libheif = await load();
    const images = new libheif.HeifDecoder().decode(bytes);
    const image = images.find((entry) => entry.is_primary()) ?? images[0];
    if (!image) throw Error('native_image_display_decode_failed');
    const width = image.get_width();
    const height = image.get_height();
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > nativeImageDisplayDimensionLimit ||
      height > nativeImageDisplayDimensionLimit ||
      !Number.isSafeInteger(width * height * 4) ||
      width * height * 4 > (process.availableMemory?.() ?? freemem())
    )
      throw Error('native_image_display_dimensions_exceeded');
    const pixels = { width, height, data: new Uint8ClampedArray(width * height * 4) };
    const result = await new Promise<Pixels>((resolve, reject) => {
      image.display(pixels, (output) =>
        output ? resolve(output) : reject(Error('native_image_display_decode_failed')),
      );
    });
    return {
      width,
      height,
      data: Buffer.from(result.data.buffer, result.data.byteOffset, result.data.byteLength),
      premultiplied: image.is_premultiplied_alpha(),
    };
  } finally {
    console.log = log;
  }
}
