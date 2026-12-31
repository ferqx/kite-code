import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { filePreviewHeaderType, mp4PreviewMediaType } from '@kite-ai/trajectory';
import { createPreviewRangeSource, previewRangeResponse } from '../electron/file-preview-range';

test('MP4 preview streams the requested range of the verified snapshot', async () => {
  const path = fileURLToPath(new URL('./fixtures/media/playback.mp4', import.meta.url));
  const bytes = await readFile(path);
  expect(filePreviewHeaderType(bytes)).toBe(mp4PreviewMediaType);
  const source = await createPreviewRangeSource(path, bytes.length);
  const signal = new AbortController().signal;
  const read = (range?: string, method = 'GET') =>
    previewRangeResponse(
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
    const source = await createPreviewRangeSource(path, 5);
    await writeFile(path, 'other');
    await utimes(path, 1, 1);
    const request = new Request('kite-preview://video/video.mp4', {
      headers: { Range: 'bytes=0-2' },
    });
    await expect(
      previewRangeResponse(source, request, new AbortController().signal, "default-src 'none'"),
    ).rejects.toThrow('preview_integrity_failed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a file changed between range chunks cannot finish with bytes from another version', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kite-stream-'));
  try {
    const path = join(root, 'movie.mp4'),
      size = 3 * 1024 * 1024;
    await writeFile(path, Buffer.alloc(size));
    const source = await createPreviewRangeSource(path, size);
    const response = await previewRangeResponse(
      source,
      new Request('kite-preview://video/video.mp4'),
      new AbortController().signal,
      '',
    );
    const reader = response.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    await writeFile(path, Buffer.alloc(size, 1));
    await utimes(path, 1, 1);
    await expect(reader.read()).rejects.toThrow('preview_integrity_failed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
