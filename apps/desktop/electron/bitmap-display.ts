import {
  nativeImageDisplayDimensionLimit,
  nativeImageDisplayPixelLimit,
} from '../src/native-image-display-bridge';

/** Uncompressed Windows and OS/2 BMP, including indexed palettes and RGB bitfields. */
export function readBitmap(input: Buffer) {
  const invalid = () => Error('native_image_display_invalid');
  const header = input.readUInt32LE(14);
  const offset = input.readUInt32LE(10);
  const core = header === 12;
  if (
    14 + header > input.length ||
    offset > input.length ||
    input.readUInt32LE(2) > input.length ||
    offset < 14 + header
  )
    throw invalid();
  const width = core ? input.readUInt16LE(18) : input.readInt32LE(18);
  const signedHeight = core ? input.readUInt16LE(20) : input.readInt32LE(22);
  const height = Math.abs(signedHeight);
  const bits = input.readUInt16LE(core ? 24 : 28);
  const planes = input.readUInt16LE(core ? 22 : 26);
  const compression = core ? 0 : input.readUInt32LE(30);
  if (
    width < 1 ||
    height < 1 ||
    width > nativeImageDisplayDimensionLimit ||
    height > nativeImageDisplayDimensionLimit ||
    width * height > nativeImageDisplayPixelLimit
  )
    throw Error('native_image_display_dimensions_exceeded');
  const bitfields = compression === 3 || compression === 6;
  if (
    planes !== 1 ||
    ![1, 4, 8, 16, 24, 32].includes(bits) ||
    (compression !== 0 && !(bitfields && (bits === 16 || bits === 32)))
  )
    throw Error('native_image_display_format_unsupported');
  const rowBytes = Math.ceil((width * bits) / 32) * 4;
  if (offset + rowBytes * height > input.length) throw invalid();

  const paletteSize = bits > 8 ? 0 : (core ? 0 : input.readUInt32LE(46)) || 2 ** bits;
  const paletteStride = core ? 3 : 4;
  if (paletteSize > 256 || 14 + header + paletteSize * paletteStride > offset) throw invalid();
  const masks = [0x7c00, 0x03e0, 0x001f, 0];
  if (bitfields) {
    const alpha = compression === 6 || header >= 56;
    if (54 + (alpha ? 16 : 12) > offset) throw invalid();
    for (let channel = 0; channel < (alpha ? 4 : 3); channel++)
      masks[channel] = input.readUInt32LE(54 + channel * 4);
  }
  let used = 0;
  const fields = masks.map((mask, channel) => {
    if (!mask && channel === 3) return { mask, low: 1, max: 0 };
    const low = (mask & -mask) >>> 0;
    const max = mask / low;
    if (!low || (bits === 16 && mask > 0xffff) || used & mask || max & (max + 1)) throw invalid();
    used |= mask;
    return { mask, low, max };
  });

  const data = Buffer.alloc(width * height * 4);
  let destination = 0;
  for (let y = 0; y < height; y++) {
    const row = offset + (signedHeight < 0 ? y : height - 1 - y) * rowBytes;
    for (let x = 0; x < width; x++, destination += 4) {
      const at = row + Math.floor((x * bits) / 8);
      if (bits === 16 || bitfields) {
        const pixel = bits === 16 ? input.readUInt16LE(at) : input.readUInt32LE(at);
        for (let channel = 0; channel < fields.length; channel++) {
          const field = fields[channel]!;
          data[destination + channel] = field.max
            ? Math.round(((((pixel & field.mask) >>> 0) / field.low) * 255) / field.max)
            : 255;
        }
        continue;
      }
      let color = at;
      if (bits <= 8) {
        const index = (input[at]! >> (8 - bits - ((x * bits) % 8))) & ((1 << bits) - 1);
        if (index >= paletteSize) throw invalid();
        color = 14 + header + index * paletteStride;
      }
      data[destination] = input[color + 2]!;
      data[destination + 1] = input[color + 1]!;
      data[destination + 2] = input[color]!;
      data[destination + 3] = 255;
    }
  }
  return { data, width, height };
}
