import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { filePreviewHeaderType, mp4PreviewMediaType } from '@kite-ai/trajectory';
import { createMp4PreviewSource, mp4PreviewResponse } from '../electron/mp4-preview';

test('MP4 preview streams the requested range of the verified snapshot', async () => {
  const path = fileURLToPath(new URL('./fixtures/media/playback.mp4', import.meta.url));
  const bytes = await readFile(path);
  expect(filePreviewHeaderType(bytes)).toBe(mp4PreviewMediaType);
  const source = await createMp4PreviewSource(path, bytes.length);
  const signal = new AbortController().signal;
  const read = (range?: string, method = 'GET') =>
    mp4PreviewResponse(
      source,
      new Request('kite-preview://video/video.mp4', {
        method,
        headers: range ? { Range: range } : {},
      }),
      signal,
      "default-src 'none'",
    );
  const interval = await read('bytes=24-127');
  expect(interval.status).toBe(206);
  expect(interval.headers.get('Content-Range')).toBe(`bytes 24-127/${bytes.length}`);
  expect(Buffer.from(await interval.arrayBuffer())).toEqual(bytes.subarray(24, 128));
  const suffix = await read('bytes=-32');
  expect(Buffer.from(await suffix.arrayBuffer())).toEqual(bytes.subarray(-32));
  const head = await read(undefined, 'HEAD');
  expect(head.status).toBe(200);
  expect(head.headers.get('Content-Length')).toBe(String(bytes.length));
  expect(head.body).toBeNull();
  const invalid = await read('bytes=16-24,80-88');
  expect(invalid.status).toBe(416);
  expect(invalid.headers.get('Content-Range')).toBe(`bytes */${bytes.length}`);
});

test('MP4 seeks refuse a snapshot changed to different bytes of the same length', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kite-mp4-snapshot-'));
  try {
    const path = join(root, 'source');
    await writeFile(path, 'known');
    const source = await createMp4PreviewSource(path, 5);
    await writeFile(path, 'other');
    await utimes(path, 1, 1);
    const request = new Request('kite-preview://video/video.mp4', {
      headers: { Range: 'bytes=0-2' },
    });
    await expect(
      mp4PreviewResponse(source, request, new AbortController().signal, "default-src 'none'"),
    ).rejects.toThrow('preview_integrity_failed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
