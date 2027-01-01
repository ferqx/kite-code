import { setImmediate as yieldTurn } from 'node:timers/promises';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { type ImageContainerFacts, imageContainer, imageOutputBytes } from '../images/format';

type Rect = { x: number; y: number; width: number; height: number };
type Difference = {
  width: number;
  height: number;
  changedPixels: number;
  totalPixels: number;
  ratio: number;
  bounds?: Rect;
};

function invalid(): never {
  throw Error('browser_capture_image_invalid');
}

function paeth(a: number, b: number, c: number) {
  const left = Math.abs(b - c);
  const up = Math.abs(a - c);
  const diagonal = Math.abs(a + b - 2 * c);
  return left <= up && left <= diagonal ? a : up <= diagonal ? b : c;
}

// Only for immutable formal screenshots already verified by the browser execution.
// Never a decoder for uploaded files, preview frames or worker-provided bytes.
async function decode(source: Uint8Array, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!(source instanceof Uint8Array) || source.byteLength > imageOutputBytes) invalid();
  const bytes = Buffer.from(source.buffer, source.byteOffset, source.byteLength);
  if (bytes.toString('latin1', 12, 16) !== 'IHDR') invalid();
  const facts: ImageContainerFacts = {};
  try {
    if (imageContainer(bytes, facts) !== 'png' || facts.apng) invalid();
  } catch {
    invalid();
  }
  const { width, height } = facts;
  if (!width || !height || width > 1920 || height > 8192 || width * height > 8388608)
    throw Error('browser_capture_dimensions');
  // Non-interlaced 8-bit RGB or RGBA only. Container verification checks every CRC.
  const channels = bytes[25] === 2 ? 3 : bytes[25] === 6 ? 4 : 0;
  if (!channels || bytes[24] !== 8 || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] !== 0)
    invalid();
  const parts: Buffer[] = [];
  let srgb = false;
  for (let offset = 33; offset < bytes.length; ) {
    const size = bytes.readUInt32BE(offset);
    const kind = bytes.toString('latin1', offset + 4, offset + 8);
    const end = offset + size + 12;
    if (kind === 'IDAT') {
      if (parts.length >= 4096) invalid();
      parts.push(bytes.subarray(offset + 8, end - 4));
    } else if (kind === 'sRGB' && !srgb && !parts.length && size === 1 && bytes[offset + 8]! <= 3) {
      srgb = true;
    } else if (kind !== 'IEND' || end !== bytes.length) invalid();
    offset = end;
  }
  if (!parts.length) invalid();
  const stride = width * channels + 1;
  const size = stride * height;
  const compressed = Buffer.concat(parts);
  let rows: Buffer;
  try {
    const result = inflateSync(compressed, { maxOutputLength: size, info: true }) as unknown as {
      buffer: Buffer;
      engine: { bytesWritten: number };
    };
    if (result.engine.bytesWritten !== compressed.length || result.buffer.length !== size)
      invalid();
    rows = result.buffer;
  } catch {
    invalid();
  }
  for (let start = 0; start < size; start += stride) {
    if (signal && start % (stride * 128) === 0) {
      await yieldTurn();
      signal.throwIfAborted();
    }
    const filter = rows[start]!;
    if (filter > 4) invalid();
    if (!filter) continue;
    for (let at = start + 1; at < start + stride; at++) {
      const left = at > start + channels ? rows[at - channels]! : 0;
      const up = start ? rows[at - stride]! : 0;
      const corner = start && at > start + channels ? rows[at - stride - channels]! : 0;
      const predictor =
        filter === 1
          ? left
          : filter === 2
            ? up
            : filter === 3
              ? (left + up) >>> 1
              : paeth(left, up, corner);
      rows[at] = rows[at]! + predictor;
    }
  }
  return { width, height, channels, stride, rows };
}

// Threshold is the maximum allowed distance per 8-bit RGBA channel.
async function difference(
  before: Uint8Array,
  after: Uint8Array,
  threshold: number,
  render: boolean,
  signal?: AbortSignal,
) {
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 255)
    throw Error('browser_control_arguments_invalid');
  const a = await decode(before, signal);
  const b = await decode(after, signal);
  const { width, height } = a;
  if (width !== b.width || height !== b.height) throw Error('browser_capture_dimensions');
  // Allocate fresh unfiltered RGB rows. Neither source samples (including
  // transparent RGB) nor source chunks are copied into this binary mask.
  const maskStride = 1 + width * 3;
  const mask = render ? Buffer.alloc(maskStride * height) : undefined;
  let changedPixels = 0,
    left = width,
    top = height,
    right = -1,
    bottom = -1;
  for (let y = 0; y < height; y++) {
    if (signal && y % 128 === 0) {
      await yieldTurn();
      signal.throwIfAborted();
    }
    let i = y * a.stride + 1,
      j = y * b.stride + 1;
    for (let x = 0; x < width; x++, i += a.channels, j += b.channels) {
      if (
        Math.abs(a.rows[i]! - b.rows[j]!) <= threshold &&
        Math.abs(a.rows[i + 1]! - b.rows[j + 1]!) <= threshold &&
        Math.abs(a.rows[i + 2]! - b.rows[j + 2]!) <= threshold &&
        Math.abs(
          (a.channels === 4 ? a.rows[i + 3]! : 255) - (b.channels === 4 ? b.rows[j + 3]! : 255),
        ) <= threshold
      )
        continue;
      changedPixels++;
      if (mask) {
        const offset = y * maskStride + 1 + x * 3;
        mask[offset] = mask[offset + 1] = mask[offset + 2] = 255;
      }
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = y;
    }
  }
  const totalPixels = width * height;
  const summary: Difference = {
    width,
    height,
    changedPixels,
    totalPixels,
    ratio: changedPixels / totalPixels,
    ...(changedPixels
      ? { bounds: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } }
      : {}),
  };
  return { summary, mask };
}

export async function compareBrowserImages(
  before: Uint8Array,
  after: Uint8Array,
  threshold: number,
  signal?: AbortSignal,
): Promise<Difference> {
  return (await difference(before, after, threshold, false, signal)).summary;
}

export async function browserDifferenceImage(
  before: Uint8Array,
  after: Uint8Array,
  threshold: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const { summary, mask } = await difference(before, after, threshold, true, signal);
  if (!mask) invalid();
  signal?.throwIfAborted();
  const png = encode(summary.width, summary.height, 3, mask);
  if (signal) {
    await yieldTurn();
    signal.throwIfAborted();
  }
  return png;
}

function chunk(kind: string, data: Buffer) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(kind, 4, 4, 'ascii');
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

// Cropped evidence carries no input authority or coordinates for future actions.
export async function cropBrowserImage(source: Uint8Array, rect: Rect): Promise<Uint8Array> {
  if (!rect || Object.keys(rect).sort().join(',') !== 'height,width,x,y')
    throw Error('browser_control_arguments_invalid');
  const { x, y, width, height } = rect;
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1
  )
    throw Error('browser_control_arguments_invalid');
  const image = await decode(source);
  if (x + width > image.width || y + height > image.height)
    throw Error('browser_capture_dimensions');
  const stride = width * image.channels + 1;
  const rows = Buffer.alloc(stride * height);
  for (let row = 0; row < height; row++) {
    const start = (y + row) * image.stride + 1 + x * image.channels;
    image.rows.copy(rows, row * stride + 1, start, start + stride - 1);
  }
  return encode(width, height, image.channels, rows);
}

function encode(width: number, height: number, channels: number, rows: Buffer) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 4 ? 6 : 2;
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 3 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  if (png.length > imageOutputBytes) invalid();
  return png;
}
