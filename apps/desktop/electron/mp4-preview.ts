import { type BigIntStats, constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { mp4PreviewMediaType } from '@kite-ai/trajectory';
import { isolatedPreviewChromeCss } from './isolated-preview-chrome';
import { nativeText } from './native-copy';
import { nativeLocale } from './native-language-host';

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

const fileIdentity = (stat: BigIntStats) =>
  [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');

/** Bind every range to the already verified, Main-owned snapshot. */
export async function createMp4PreviewSource(path: string, size: number) {
  const stat = await lstat(path, { bigint: true });
  if (!Number.isSafeInteger(size) || size < 1 || !stat.isFile() || stat.size !== BigInt(size))
    throw Error('preview_integrity_failed');
  return { path, size, identity: fileIdentity(stat) };
}

export async function mp4PreviewResponse(
  { path, size, identity }: Awaited<ReturnType<typeof createMp4PreviewSource>>,
  request: Request,
  owner: AbortSignal,
  csp: string,
) {
  const signal = AbortSignal.any([owner, request.signal]);
  signal.throwIfAborted();
  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Content-Type': mp4PreviewMediaType,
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

  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat({ bigint: true });
    signal.throwIfAborted();
    if (!stat.isFile() || fileIdentity(stat) !== identity) throw Error('preview_integrity_failed');
    const stream = file.createReadStream({ ...span, signal });
    const body = Readable.toWeb(stream, { strategy: { highWaterMark: 1 } });
    return new Response(body as unknown as ReadableStream<Uint8Array>, { status, headers });
  } catch (error) {
    await file.close();
    throw error;
  }
}

export function mp4PreviewDocument() {
  return `<!doctype html><html lang="${nativeLocale()}" class="kite-file-preview-chrome"><meta charset="utf-8">
<meta name="color-scheme" content="light dark"><style>
${isolatedPreviewChromeCss}
body{margin:0;background:var(--office-background);font:14px/1.5 var(--office-font)}
main{box-sizing:border-box;min-height:100vh;display:grid;place-items:center;padding:12px}
video{width:100%;max-height:calc(100vh - 24px);aspect-ratio:16 / 9;object-fit:contain;background:#111}
#video-error{position:relative;z-index:1;grid-area:1 / 1;padding:16px;text-align:center;background:var(--office-background);border-radius:8px}
video{grid-area:1 / 1}
button{color:inherit;background:var(--office-card);border:1px solid var(--office-border);border-radius:6px;padding:4px 12px;font:inherit}
</style><main><video id="video" controls preload="metadata" playsinline disablepictureinpicture disableremoteplayback
  controlslist="nodownload nofullscreen noremoteplayback" aria-label="${nativeText('mp4VideoPreview')}" src="video.mp4"></video>
<div id="video-error" hidden><p role="status">${nativeText('cannotPlayThisMp4RetryOrOpenIt')}</p><button id="video-retry" type="button">${nativeText('retry')}</button></div></main>
<script>
const video = document.getElementById('video');
const failure = document.getElementById('video-error');
function showFailure() { video.style.visibility = 'hidden'; failure.hidden = false; }
video.addEventListener('error', showFailure);
if (video.error) showFailure();
document.getElementById('video-retry').addEventListener('click', () => {
  failure.hidden = true;
  video.style.visibility = '';
  video.load();
  video.focus({preventScroll:true});
});
document.addEventListener('visibilitychange', () => { if (document.hidden) video.pause(); });
addEventListener('pagehide', () => video.pause());
</script></html>`;
}
