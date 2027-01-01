import { expect, test } from 'bun:test';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import type { Json, ToolContext, ToolResult } from '../../../src/extensions';
import { publishPageOutput } from '../../../src/tools/browser/receipt-artifact';
import {
  browserDifferenceImage,
  compareBrowserImages,
  cropBrowserImage,
} from '../../../src/tools/browser/script-image';
import { imageContainer } from '../../../src/tools/images/format';

function chunk(name: string, bytes: number[] | Buffer) {
  const body = Buffer.concat([Buffer.from(name), Buffer.from(bytes)]);
  const size = Buffer.alloc(4),
    crc = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, crc]);
}
function png(
  rows: number[] | Buffer,
  width = 1,
  height = 1,
  color = 2,
  extra: Buffer = Buffer.alloc(0),
  suffix: Buffer = Buffer.alloc(0),
) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = color;
  const stream = Buffer.concat([deflateSync(Buffer.from(rows)), suffix]);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    extra,
    chunk('IDAT', stream.subarray(0, 3)),
    chunk('IDAT', stream.subarray(3)),
    chunk('IEND', []),
  ]);
}

const row = (filter: number, a: number, b: number) => [filter, a, a, a, b, b, b];
// Independently encoded rows for None, Sub, Up, Average, Paeth.
const filtered = png(
  [...row(0, 10, 30), ...row(1, 20, 50), ...row(2, 10, 30), ...row(3, 25, 60), ...row(4, 10, 5)],
  2,
  5,
);
const samples = [10, 30, 20, 70, 30, 100, 40, 130, 50, 135];
const rgba = () => samples.flatMap((v, i) => [...(i % 2 === 0 ? [0] : []), v, v, v, 255]);

function maskRows(mask: Uint8Array) {
  const image = Buffer.from(mask);
  expect(imageContainer(image)).toBe('png');
  expect(image[25]).toBe(2);
  const size = image.readUInt32BE(33);
  expect(image.toString('ascii', 37, 41)).toBe('IDAT');
  expect(image.toString('ascii', 49 + size, 53 + size)).toBe('IEND');
  expect(image.length).toBe(57 + size);
  return inflateSync(image.subarray(41, 41 + size));
}

test('difference masks reveal only changed positions, including alpha and strict channel thresholds', async () => {
  const changed = rgba();
  changed[10] = 25;
  changed[35] = 248;
  const other = png(changed, 2, 5, 6, chunk('sRGB', [0]));
  for (const threshold of [0, 4, 5, 7, 255]) {
    const mask = await browserDifferenceImage(filtered, other, threshold);
    const pixels = maskRows(mask);
    const expected = Buffer.alloc(35);
    if (threshold < 5) expected.fill(255, 8, 11);
    if (threshold < 7) expected.fill(255, 25, 28);
    expect(pixels).toEqual(expected);
    const summary = await compareBrowserImages(filtered, other, threshold);
    expect(pixels.filter((v) => v === 255).length).toBe(summary.changedPixels * 3);
    expect(await browserDifferenceImage(other, filtered, threshold)).toEqual(mask);
  }
  const hidden = png([0, 123, 45, 67, 0], 1, 1, 6);
  const replaced = png([0, 123, 45, 68, 0], 1, 1, 6);
  expect(await browserDifferenceImage(hidden, replaced, 0)).toEqual(
    await browserDifferenceImage(png([0, 0, 0, 0]), png([0, 255, 255, 255]), 0),
  );
  expect([...maskRows(await browserDifferenceImage(hidden, hidden, 0))]).toEqual([0, 0, 0, 0]);
});

test('difference masks bound long pages, reject extreme dimensions and honor cancellation during work', async () => {
  const rows = Buffer.alloc(8192 * 4);
  const tall = png(rows, 1, 8192);
  rows[rows.length - 1] = 12;
  const after = png(rows, 1, 8192);
  const output = maskRows(await browserDifferenceImage(tall, after, 11));
  expect(output.length).toBe(rows.length);
  expect(output.subarray(0, -4).every((v) => !v)).toBe(true);
  expect([...output.subarray(-4)]).toEqual([0, 255, 255, 255]);
  for (const dimensions of [
    [1, 8193],
    [1025, 8192],
    [1921, 1],
    [2, 5],
  ] as const) {
    await expect(
      browserDifferenceImage(tall, png([0, 1, 2, 3], dimensions[0], dimensions[1]), 0),
    ).rejects.toThrow(/browser_capture_(dimensions|image_invalid)/);
  }
  await expect(browserDifferenceImage(tall, filtered, 0)).rejects.toThrow(
    'browser_capture_dimensions',
  );
  const abort = new AbortController();
  const interrupted = browserDifferenceImage(tall, after, 0, abort.signal);
  abort.abort(Error('fixture cancelled'));
  await expect(interrupted).rejects.toThrow('fixture cancelled');
  await expect(browserDifferenceImage(tall, after, 0, abort.signal)).rejects.toThrow(
    'fixture cancelled',
  );
});

test('element evidence publishes only the bounded pixels and never falls back to a viewport', async () => {
  const published: Buffer[] = [];
  const context = {
    signal: new AbortController().signal,
    artifacts: {
      async publish(input: { content: Uint8Array; mediaType: string }) {
        published.push(Buffer.from(input.content));
        return { id: 'image', size: String(input.content.length), mediaType: input.mediaType };
      },
    },
  } as unknown as ToolContext;
  const clip = { x: 1, y: 2, width: 1, height: 2 };
  const result = (extra: Json): ToolResult => ({
    outcome: 'succeeded',
    content: 'not part of the receipt',
    details: {
      value: {
        width: 2,
        height: 5,
        mediaType: 'image/png',
        data: filtered.toString('base64'),
        clip: extra,
      },
    },
  });
  for (const rect of [null, { ...clip, x: -1 }, { ...clip, y: 4 }, { ...clip, width: 1.5 }]) {
    await expect(publishPageOutput(result(rect), true, context, true)).rejects.toThrow(
      'browser_output_invalid',
    );
  }
  await expect(publishPageOutput(result(clip), true, context)).rejects.toThrow(
    'browser_output_invalid',
  );
  expect(published).toHaveLength(0);
  const receipt = await publishPageOutput(result(clip), true, context, true);
  expect(receipt.details).toEqual({ mediaType: 'image/png', width: 1, height: 2, clip });
  expect(JSON.stringify(receipt)).not.toContain(filtered.toString('base64'));
  expect(published).toEqual([Buffer.from(await cropBrowserImage(filtered, clip))]);
});

test('all PNG row filters, split streams, RGB and opaque RGBA compare as pixels', async () => {
  expect(await compareBrowserImages(filtered, png(rgba(), 2, 5, 6), 0)).toEqual({
    width: 2,
    height: 5,
    changedPixels: 0,
    totalPixels: 10,
    ratio: 0,
  });
  const changed = rgba();
  changed[10] = 25;
  changed[35] = 248;
  expect(await compareBrowserImages(filtered, png(changed, 2, 5, 6), 4)).toMatchObject({
    changedPixels: 2,
    ratio: 0.2,
    bounds: { x: 0, y: 1, width: 2, height: 3 },
  });
  expect(await compareBrowserImages(filtered, png(changed, 2, 5, 6), 5)).toMatchObject({
    changedPixels: 1,
    bounds: { x: 1, y: 3, width: 1, height: 1 },
  });
  expect(await compareBrowserImages(filtered, png(changed, 2, 5, 6), 7)).not.toHaveProperty(
    'bounds',
  );
});

test('crop extracts only the requested rows, with exact dimensions, CRC and no inherited metadata', async () => {
  const cropped = Buffer.from(
    await cropBrowserImage(filtered, { x: 1, y: 2, width: 1, height: 3 }),
  );
  expect(imageContainer(cropped)).toBe('png');
  expect([cropped.readUInt32BE(16), cropped.readUInt32BE(20)]).toEqual([1, 3]);
  expect([...inflateSync(cropped.subarray(41, 41 + cropped.readUInt32BE(33)))]).toEqual([
    0, 100, 100, 100, 0, 130, 130, 130, 0, 135, 135, 135,
  ]);
  const transparent = png([0, 255, 0, 0, 0], 1, 1, 6, chunk('sRGB', [0]));
  const copy = await cropBrowserImage(transparent, { x: 0, y: 0, width: 1, height: 1 });
  expect(await compareBrowserImages(transparent, copy, 0)).toMatchObject({ changedPixels: 0 });
});

test('invalid rectangles, thresholds and mismatched dimensions cannot produce evidence', async () => {
  const rect = { x: 0, y: 0, width: 2, height: 5 };
  for (const patch of [
    { x: -1 },
    { y: 0.5 },
    { width: 0 },
    { height: NaN },
    { width: 3 },
    { y: 1 },
    { top: 1 },
  ]) {
    await expect(cropBrowserImage(filtered, { ...rect, ...patch })).rejects.toThrow();
  }
  for (const threshold of [-1, 0.5, 256, NaN, Infinity]) {
    await expect(browserDifferenceImage(filtered, filtered, threshold)).rejects.toThrow(
      'browser_control_arguments_invalid',
    );
    await expect(compareBrowserImages(filtered, filtered, threshold)).rejects.toThrow(
      'browser_control_arguments_invalid',
    );
  }
  await expect(compareBrowserImages(filtered, png([0, 1, 2, 3]), 0)).rejects.toThrow(
    'browser_capture_dimensions',
  );
});

test('rejects corrupt, oversized, animated, trailing and under/over-expanded streams', async () => {
  const badCRC = Buffer.from(filtered);
  badCRC[30] = 0xff;
  const rgb = [0, 1, 2, 3];
  for (const bytes of [
    badCRC,
    filtered.subarray(0, -1),
    Buffer.concat([filtered, Buffer.from([1])]),
    png(rgb, 1921),
    png(rgb, 1, 1081),
    png(rgb, 0),
    png(rgb, 1, 1, 3),
    png(rgb, 1, 1, 2, chunk('acTL', [0, 0, 0, 1, 0, 0, 0, 0])),
    png(rgb, 1, 1, 2, chunk('IHDR', Array(13).fill(0))),
    png(rgb, 1, 1, 2, Buffer.alloc(0), deflateSync(Buffer.from(rgb))),
    png([5, 1, 2, 3]),
    png([0, 1]),
    png([...rgb, 4]),
    png(Array(65536).fill(0)),
    Buffer.alloc(8 * 1024 * 1024 + 1),
  ]) {
    await expect(browserDifferenceImage(filtered, bytes, 0)).rejects.toThrow(
      /browser_capture_(image_invalid|dimensions)/,
    );
    await expect(compareBrowserImages(bytes, filtered, 0)).rejects.toThrow(
      /browser_capture_(image_invalid|dimensions)/,
    );
  }
});
