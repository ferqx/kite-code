export function bitmapSample() {
  const width = 3;
  const height = 2;
  const offset = 54;
  const stride = 12;
  const bmp = Buffer.alloc(offset + stride * height);
  bmp.write('BM');
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(offset, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(-height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      bmp.set(y === 0 ? [0, 0, 255] : [255, 0, 0], offset + y * stride + x * 3);
  return bmp;
}

/** Two RGB TIFF directories with different dimensions, one raw strip per page. */
export function tiffSample() {
  const pages = [
    { width: 20, height: 10, red: 255 },
    { width: 8, height: 16, red: 0 },
  ];
  const entries = 10;
  const directorySize = 2 + entries * 12 + 4;
  let dataAt = 8 + directorySize * pages.length;
  const tiff = Buffer.alloc(
    dataAt + pages.reduce((size, page) => size + 6 + page.width * page.height * 3, 0),
  );
  tiff.write('II');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  for (const [index, page] of pages.entries()) {
    const directory = 8 + index * directorySize;
    const bytes = page.width * page.height * 3;
    tiff.writeUInt16LE(entries, directory);
    const tags = [
      [256, 4, 1, page.width],
      [257, 4, 1, page.height],
      [258, 3, 3, dataAt],
      [259, 3, 1, 1],
      [262, 3, 1, 2],
      [273, 4, 1, dataAt + 6],
      [277, 3, 1, 3],
      [278, 4, 1, page.height],
      [279, 4, 1, bytes],
      [284, 3, 1, 1],
    ];
    for (const [entry, [tag, type, count, value]] of tags.entries()) {
      const position = directory + 2 + entry * 12;
      tiff.writeUInt16LE(tag!, position);
      tiff.writeUInt16LE(type!, position + 2);
      tiff.writeUInt32LE(count!, position + 4);
      tiff.writeUInt32LE(value!, position + 8);
    }
    tiff.writeUInt32LE(
      index === pages.length - 1 ? 0 : directory + directorySize,
      directory + 2 + entries * 12,
    );
    for (let channel = 0; channel < 3; channel++) tiff.writeUInt16LE(8, dataAt + channel * 2);
    for (let pixel = 0; pixel < bytes; pixel += 3)
      tiff.set([page.red, 0, 255 - page.red], dataAt + 6 + pixel);
    dataAt += 6 + bytes;
  }
  return tiff;
}

export const svgSample = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="31" height="21"><rect width="31" height="21" fill="red"/></svg>',
);

// Synthetic 24×16 RGB(232,32,16) image, encoded with pillow-heif 1.9.0.
export const heicSample = Buffer.from(
  'AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAXxtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAABoAABAAAAAAAAADYAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAA5waXRtAAAAAAABAAAA/GlwcnAAAADcaXBjbwAAAHVodmNDAQNwAAAAkAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQGEAAQApQgEBA3AAAAMAkAAAAwAAAwAeoCCBBZbqrprm4CGgwIAAAAyAAAADAIRiAAEABkQBwXPBiQAAABNjb2xybmNseAABAA0ABoAAAAAUaXNwZQAAAAAAAABAAAAAQAAAAChjbGFwAAAAGAAAAAEAAAAQAAAAAf///9gAAAAC////0AAAAAIAAAAQcGl4aQAAAAADCAgIAAAAGGlwbWEAAAAAAAAAAQABBYECAwWEAAAAPm1kYXQAAAAyKAGvBHIWhzRlA4p4/xDL//8oueQ/PqX+7++QUvpSPdrpAfAt0EyxsWhkRFAbtJL+BQc=',
  'base64',
);
