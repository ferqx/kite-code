import type { ArtifactRef, Json, ToolContext, ToolResult } from '../../extensions';
import { cropBrowserImage } from './script-image';

const files = new Map([
  ['download.pdf', 'application/pdf'],
  ['download.png', 'image/png'],
  ['download.jpg', 'image/jpeg'],
  ['download.txt', 'text/plain'],
  ['download.csv', 'text/csv'],
  ['download.json', 'application/json'],
]);
const limit = 4 * 1024 * 1024;
function refuse(): never {
  throw Error('browser_output_invalid');
}
function object(v: unknown): Record<string, Json> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) refuse();
  return v as Record<string, Json>;
}
function small(n: Json | undefined, max: number): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= max;
}
function region(raw: Json | undefined) {
  const { x, y, width, height } = object(raw);
  if (
    typeof x !== 'number' ||
    !Number.isSafeInteger(x) ||
    x < 0 ||
    typeof y !== 'number' ||
    !Number.isSafeInteger(y) ||
    y < 0 ||
    !small(width, 1920) ||
    !small(height, 1080) ||
    x + width > 1920 ||
    y + height > 1080
  )
    refuse();
  return { x, y, width, height };
}
function checkedMetadata(
  image: boolean,
  raw: Record<string, Json>,
  size: number,
): Record<string, Json> {
  const { mediaType, name, width, height, annotations } = raw;
  if (!image) {
    if (
      typeof name !== 'string' ||
      typeof mediaType !== 'string' ||
      files.get(name) !== mediaType ||
      Number(raw.bytes) !== size
    )
      refuse();
    return { name, mediaType, bytes: String(size) };
  }
  if (
    !['image/png', 'image/jpeg'].includes(String(mediaType)) ||
    !small(width, 1920) ||
    !small(height, annotations === undefined ? 8192 : 1080) ||
    width * height > 8388608
  )
    refuse();
  let boxes: Json[] | undefined;
  const clip = raw.clip === undefined ? undefined : region(raw.clip);
  if (
    clip &&
    (clip.width !== width ||
      clip.height !== height ||
      mediaType !== 'image/png' ||
      annotations !== undefined)
  )
    refuse();
  if (annotations !== undefined) {
    if (!Array.isArray(annotations) || annotations.length > 64) refuse();
    boxes = annotations.map((item) => {
      const { index, x, y, width: w, height: h, role } = object(item);
      if (
        !small(index, 64) ||
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        typeof w !== 'number' ||
        typeof h !== 'number' ||
        ![x, y, w, h].every(Number.isFinite) ||
        x < 0 ||
        y < 0 ||
        w <= 0 ||
        h <= 0 ||
        x + w > Number(width) + 1 ||
        y + h > Number(height) + 1 ||
        typeof role !== 'string' ||
        !/^[a-z][a-z0-9_-]{0,35}$/i.test(role)
      )
        refuse();
      return { index, x, y, width: w, height: h, role };
    });
  }
  return {
    mediaType: mediaType!,
    width: width!,
    height: height!,
    ...(clip ? { clip } : {}),
    ...(boxes ? { annotations: boxes } : {}),
  };
}

// The private page operation consumes the body before its result is stored.
// Neither page-selected names nor raw bytes are copied into tool text/history.
export async function publishPageOutput(
  result: ToolResult,
  image: boolean,
  context: ToolContext,
  element = false,
): Promise<ToolResult> {
  if (result.outcome !== 'succeeded') return result;
  if (!context.artifacts) refuse();
  const raw = object(object(result.details).value);
  if (!image) {
    if (
      typeof raw.downloadId !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(raw.downloadId) ||
      typeof raw.completed !== 'boolean'
    )
      refuse();
    if (!raw.completed) {
      if (Object.keys(raw).length !== 2) refuse();
      return { outcome: 'succeeded', content: JSON.stringify(raw), details: raw };
    }
  }
  if (typeof raw.data !== 'string' || raw.data.length > 4 * Math.ceil(limit / 3)) refuse();
  let bytes = Buffer.from(raw.data, 'base64');
  if (!bytes.length || bytes.length > limit || bytes.toString('base64') !== raw.data) refuse();
  if (element) {
    const clip = region(raw.clip);
    if (
      !image ||
      raw.mediaType !== 'image/png' ||
      raw.annotations !== undefined ||
      !small(raw.width, 1920) ||
      !small(raw.height, 1080) ||
      clip.x + clip.width > raw.width ||
      clip.y + clip.height > raw.height ||
      bytes.length < 24 ||
      bytes.readUInt32BE(16) !== raw.width ||
      bytes.readUInt32BE(20) !== raw.height
    )
      refuse();
    context.signal.throwIfAborted();
    bytes = Buffer.from(await cropBrowserImage(bytes, clip));
  } else if (raw.clip !== undefined) refuse();
  const details = checkedMetadata(
    image,
    element ? { ...raw, ...region(raw.clip) } : raw,
    bytes.length,
  );
  if (!image) {
    details.downloadId = raw.downloadId!;
    details.completed = true;
  }
  if (
    image &&
    (details.mediaType === 'image/png'
      ? bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a'
      : bytes.toString('hex', 0, 3) !== 'ffd8ff' || bytes.subarray(-2).toString('hex') !== 'ffd9')
  )
    refuse();
  context.signal.throwIfAborted();
  const ref = await context.artifacts.publish({
    key: image ? 'browser-evidence' : 'browser-download',
    content: bytes,
    mediaType: String(details.mediaType),
  });
  context.signal.throwIfAborted();
  return { outcome: 'succeeded', content: JSON.stringify(details), details, artifactRefs: [ref] };
}

export async function preparePageOutput(
  result: ToolResult,
  key: string,
  context: ToolContext,
  signal: AbortSignal,
): Promise<{
  publish: () => Promise<ArtifactRef>;
  metadata: Record<string, Json>;
  bytes: Uint8Array;
}> {
  const image = key !== 'browser-download';
  const [source] = result.artifactRefs ?? [];
  if (
    !context.artifacts ||
    !source ||
    result.artifactRefs?.length !== 1 ||
    source.scope?.kind !== 'execution' ||
    !/^[1-9][0-9]{0,6}$/.test(source.size) ||
    Number(source.size) > limit
  )
    refuse();
  const metadata = checkedMetadata(image, object(result.details), Number(source.size));
  if (source.mediaType !== metadata.mediaType) refuse();
  const bytes = await context.artifacts.read(source);
  context.signal.throwIfAborted();
  signal.throwIfAborted();
  if (bytes.byteLength !== Number(source.size)) refuse();
  const artifacts = context.artifacts;
  // A conditional image must not occupy an artifact slot before comparison.
  async function publish() {
    context.signal.throwIfAborted();
    signal.throwIfAborted();
    const ref = await artifacts.publish({ key, mediaType: source!.mediaType, content: bytes });
    context.signal.throwIfAborted();
    signal.throwIfAborted();
    return ref;
  }
  return { publish, metadata, bytes };
}
