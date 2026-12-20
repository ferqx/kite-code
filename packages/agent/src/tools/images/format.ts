import { AgentError } from '../../storage/types';

export const imageInputBytes = 16 * 1024 * 1024;
export const imageOutputBytes = 8 * 1024 * 1024;
export const imageInputPixels = 32_000_000;
export const imageInputDimension = 16384;
export const imageOutputDimension = 2048;
export const imageTimeoutMs = 30_000;
export const imageBatchCount = 10;
export const imageBatchBytes = 16 * 1024 * 1024;

export { isLocalImageMediaType, type LocalImageMediaType } from '../../input-images';

const invalid = (): never => {
  throw new AgentError('image_invalid');
};
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

export type ImageContainerFacts = {
  apng?: true;
  webpAnimated?: true;
  frames?: number;
  width?: number;
  height?: number;
};

/** Container validation runs in the codec process, before native pixel decoding. */
export function imageContainer(
  bytes: Uint8Array,
  animation?: ImageContainerFacts,
): 'png' | 'jpeg' | 'webp' | 'gif' {
  if (!bytes.length) invalid();
  if (bytes.length > imageInputBytes) throw new AgentError('image_input_too_large');
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
    let offset = 8,
      count = 0,
      pixels = false;
    while (offset + 12 <= data.length) {
      const size = data.readUInt32BE(offset),
        end = offset + size + 12;
      if (end > data.length) invalid();
      const kind = data.toString('ascii', offset + 4, offset + 8);
      if (count++ === 0) {
        if (kind !== 'IHDR' || size !== 13) invalid();
        if (animation) {
          animation.width = data.readUInt32BE(offset + 8);
          animation.height = data.readUInt32BE(offset + 12);
        }
      }
      let crc = 0xffffffff;
      for (let at = offset + 4; at < end - 4; at++)
        crc = crcTable[(crc ^ data[at]!) & 255]! ^ (crc >>> 8);
      if ((crc ^ 0xffffffff) >>> 0 !== data.readUInt32BE(end - 4)) invalid();
      if (kind === 'IDAT') pixels = true;
      if (
        animation &&
        ['acTL', 'fcTL', 'fdAT'].includes(data.toString('latin1', offset + 4, offset + 8))
      )
        animation.apng = true;
      if (kind === 'IEND') {
        if (size || !pixels || end !== data.length) invalid();
        return 'png';
      }
      offset = end;
    }
    return invalid();
  }
  if (data[0] === 255 && data[1] === 216) {
    // Native failOn:warning additionally validates scan data, including partial MCU rows.
    if (data.length < 4 || data[data.length - 2] !== 255 || data[data.length - 1] !== 217)
      invalid();
    return 'jpeg';
  }
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    if (data.length < 20 || data.readUInt32LE(4) + 8 !== data.length) invalid();
    let offset = 12;
    while (offset + 8 <= data.length) {
      const size = data.readUInt32LE(offset + 4);
      const end = offset + 8 + size + (size & 1);
      if (end > data.length) invalid();
      if (animation) {
        const kind = data.toString('latin1', offset, offset + 4);
        if (kind === 'VP8X') {
          if (size !== 10 || animation.width !== undefined) invalid();
          animation.width = data.readUIntLE(offset + 12, 3) + 1;
          animation.height = data.readUIntLE(offset + 15, 3) + 1;
        }
        if (
          kind === 'ANIM' ||
          kind === 'ANMF' ||
          (kind === 'VP8X' && size > 0 && (data[offset + 8]! & 0x02) !== 0)
        )
          animation.webpAnimated = true;
        if (kind === 'ANMF') {
          if (size < 16 || animation.width === undefined || animation.height === undefined)
            invalid();
          const x = data.readUIntLE(offset + 8, 3) * 2;
          const y = data.readUIntLE(offset + 11, 3) * 2;
          const width = data.readUIntLE(offset + 14, 3) + 1;
          const height = data.readUIntLE(offset + 17, 3) + 1;
          if (x + width > animation.width! || y + height > animation.height!) invalid();
          animation.frames = (animation.frames ?? 0) + 1;
        }
      }
      offset = end;
    }
    if (offset !== data.length) invalid();
    return 'webp';
  }
  if (['GIF87a', 'GIF89a'].includes(data.toString('ascii', 0, 6))) {
    if (data.length < 14) invalid();
    if (animation) {
      animation.width = data.readUInt16LE(6);
      animation.height = data.readUInt16LE(8);
    }
    let offset = 13 + (data[10]! & 128 ? 3 * (1 << ((data[10]! & 7) + 1)) : 0),
      frames = 0;
    const blocks = () => {
      for (;;) {
        if (offset >= data.length) invalid();
        const size = data[offset++]!;
        if (!size) return;
        offset += size;
        if (offset > data.length) invalid();
      }
    };
    while (offset < data.length) {
      const kind = data[offset++];
      if (kind === 0x3b) {
        if (!frames || offset !== data.length) invalid();
        if (animation) animation.frames = frames;
        return 'gif';
      }
      if (kind === 0x21) {
        if (offset++ >= data.length) invalid();
        blocks();
      } else if (kind === 0x2c) {
        if (offset + 9 >= data.length) invalid();
        if (animation) {
          const x = data.readUInt16LE(offset);
          const y = data.readUInt16LE(offset + 2);
          const width = data.readUInt16LE(offset + 4);
          const height = data.readUInt16LE(offset + 6);
          if (!width || !height || x + width > animation.width! || y + height > animation.height!)
            invalid();
        }
        const packed = data[offset + 8]!;
        offset += 9 + (packed & 128 ? 3 * (1 << ((packed & 7) + 1)) : 0);
        if (offset >= data.length || data[offset]! < 2 || data[offset]! > 8) invalid();
        offset++;
        blocks();
        frames++;
      } else invalid();
    }
    return invalid();
  }
  throw new AgentError('image_format_unsupported');
}
