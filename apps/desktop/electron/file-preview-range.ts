import { type BigIntStats, constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { mp4PreviewMediaType } from '@kite-ai/trajectory';

function byteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return undefined;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix < 1) return undefined;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const last = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(last) || start >= size || last < start)
    return undefined;
  return { start, end: Math.min(last, size - 1) };
}

export const fileIdentity = (stat: BigIntStats) =>
  [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');

/** Bind each range to an authorized original or a Main-owned snapshot. */
export async function createPreviewRangeSource(
  path: string,
  size: number,
  expectedIdentity?: string,
) {
  const stat = await lstat(path, { bigint: true });
  if (
    !Number.isSafeInteger(size) ||
    size < 1 ||
    !stat.isFile() ||
    stat.size !== BigInt(size) ||
    (expectedIdentity && fileIdentity(stat) !== expectedIdentity)
  )
    throw Error('preview_integrity_failed');
  return { path, size, identity: fileIdentity(stat) };
}

export async function previewRangeResponse(
  { path, size, identity }: Awaited<ReturnType<typeof createPreviewRangeSource>>,
  request: Request,
  owner: AbortSignal,
  csp: string,
  mime: string = mp4PreviewMediaType,
) {
  const signal = AbortSignal.any([owner, request.signal]);
  signal.throwIfAborted();
  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Content-Type': mime,
    ...(mime === 'application/octet-stream' ? { 'Access-Control-Allow-Origin': 'null' } : {}),
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  const range = request.headers.get('Range');
  const span = range ? byteRange(range, size) : { start: 0, end: size - 1 };
  if (!span) {
    headers.set('Content-Range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  const status = range ? 206 : 200;
  headers.set('Content-Length', String(span.end - span.start + 1));
  if (range) headers.set('Content-Range', `bytes ${span.start}-${span.end}/${size}`);
  if (request.method === 'HEAD') return new Response(null, { status, headers });

  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat({ bigint: true });
    signal.throwIfAborted();
    if (!stat.isFile() || fileIdentity(stat) !== identity) throw Error('preview_integrity_failed');
    let position = span.start;
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      signal.removeEventListener('abort', abort);
      await file.close();
    };
    const abort = () => {
      void close().catch(() => {});
    };
    signal.addEventListener('abort', abort, { once: true });
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          try {
            signal.throwIfAborted();
            const chunk = new Uint8Array(Math.min(1024 * 1024, span.end - position + 1));
            const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
            if (!bytesRead || fileIdentity(await file.stat({ bigint: true })) !== identity)
              throw Error('preview_integrity_failed');
            signal.throwIfAborted();
            position += bytesRead;
            controller.enqueue(chunk.subarray(0, bytesRead));
            if (position > span.end) {
              await close();
              controller.close();
            }
          } catch (error) {
            await close();
            throw error;
          }
        },
        cancel: close,
      },
      { highWaterMark: 0 },
    );
    return new Response(body, { status, headers });
  } catch (error) {
    await file.close();
    throw error;
  }
}
