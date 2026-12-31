import {
  type NativeImageDisplayRegion,
  nativeImageDisplayDimensionLimit,
  nativeImageDisplayRegionFits,
} from '../src/native-image-display-bridge';

/** Uncompressed Windows and OS/2 BMP, including indexed palettes and RGB bitfields. */
export function readBitmap(input: Buffer, edge: number, region: NativeImageDisplayRegion | null) {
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
    !Number.isSafeInteger(width * height)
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

  if (region && !nativeImageDisplayRegionFits(region, width, height)) throw invalid();
  const area = region ?? { left: 0, top: 0, width, height };
  // Average source rows into one output row at a time. Point sampling can
  // erase fine chart lines or an entire alternating pixel pattern.
  const scale = Math.min(1, edge / Math.max(area.width, area.height));
  const w = Math.max(1, Math.round(area.width * scale)),
    h = Math.max(1, Math.round(area.height * scale));
  const data = Buffer.alloc(w * h * 4);
  const alpha = fields[3]!;
  const hasAlpha = bitfields && !!alpha.max;
  const sums = new Float64Array(w * 4);
  const ends = Array.from(
    { length: w },
    (_, i) => area.left + Math.floor(((i + 1) * area.width) / w),
  );
  let top = area.top;
  for (let j = 0; j < h; j++) {
    const bottom = area.top + Math.floor(((j + 1) * area.height) / h);
    sums.fill(0);
    for (let y = top; y < bottom; y++) {
      const row = offset + (signedHeight < 0 ? y : height - 1 - y) * rowBytes;
      let x = area.left;
      for (let i = 0; i < w; i++)
        for (; x < ends[i]!; x++) {
          const at = row + Math.floor((x * bits) / 8);
          if (bits === 16 || bitfields) {
            const pixel = bits === 16 ? input.readUInt16LE(at) : input.readUInt32LE(at);
            const opacity = hasAlpha ? ((pixel & alpha.mask) >>> 0) / alpha.low / alpha.max : 1;
            for (let c = 0; c < 3; c++) {
              const field = fields[c]!;
              sums[4 * i + c]! +=
                (((((pixel & field.mask) >>> 0) / field.low) * 255) / field.max) * opacity;
            }
            sums[4 * i + 3]! += 255 * opacity;
            continue;
          }
          let color = at;
          if (bits <= 8) {
            const index = (input[at]! >> (8 - bits - ((x * bits) % 8))) & ((1 << bits) - 1);
            if (index >= paletteSize) throw invalid();
            color = 14 + header + index * paletteStride;
          }
          sums[i * 4]! += input[color + 2]!;
          sums[i * 4 + 1]! += input[color + 1]!;
          sums[i * 4 + 2]! += input[color]!;
          sums[i * 4 + 3]! += 255;
        }
    }
    for (let i = 0; i < w; i++) {
      const count = (bottom - top) * (ends[i]! - (ends[i - 1] ?? area.left));
      const weight = hasAlpha ? sums[i * 4 + 3]! / 255 : count;
      const index = (j * w + i) * 4;
      if (weight)
        for (let c = 0; c < 3; c++) data[index + c] = Math.round(sums[i * 4 + c]! / weight);
      data[index + 3] = Math.round(sums[i * 4 + 3]! / count);
    }
    top = bottom;
  }
  return { data, width: w, height: h, sourceWidth: width, sourceHeight: height };
}
