import { createHash } from 'node:crypto';
import { AgentError, type Json } from '../storage/types';

export interface ModelBodyPart {
  hash: string;
  size: number;
  base64: boolean;
  /** Present only for deflated private text. size and hash always describe stored bytes. */
  rawSize?: number;
}

export const archivedModelBodyId = /^model-body-[a-f0-9]{64}$/;
const minPart = 16 * 1024;
const maxPart = 128 * 1024;
const boundaryMask = (1 << 16) - 1;
const gear = Uint32Array.from({ length: 256 }, (_, byte) => {
  const value = Math.imul(byte + 1, 0x9e3779b1);
  return Math.imul(value ^ (value >>> 16), 0x85ebca6b) >>> 0;
});
const dataPrefix = Buffer.from('"data":"');

/** Content boundaries survive inserted history. Verified image encoding can reuse existing binary blobs. */
export function* splitModelBody(
  bytes: Buffer,
  images: readonly string[],
): Generator<{ part: ModelBodyPart; bytes: Buffer }> {
  const part = (content: Buffer, base64 = false) => ({
    part: {
      hash: createHash('sha256').update(content).digest('hex'),
      size: content.length,
      base64,
    },
    bytes: content,
  });
  function* text(start: number, end: number) {
    let hash = 0;
    for (let offset = start; offset < end; offset++) {
      hash = ((hash << 1) + gear[bytes[offset]!]!) >>> 0;
      const length = offset + 1 - start;
      if (length < minPart || (length < maxPart && (hash & boundaryMask) !== 0)) continue;
      yield part(bytes.subarray(start, offset + 1));
      start = offset + 1;
      hash = 0;
    }
    if (start < end) yield part(bytes.subarray(start, end));
  }
  let start = 0;
  let search = 0;
  for (const image of images) {
    // Only replace an exact quoted canonical value. The final whole-body digest
    // also proves that no field, separator or noncanonical encoding was altered.
    const encoded = Buffer.from(image, 'ascii');
    if (encoded.length < minPart) continue;
    const patterns = [dataPrefix, encoded, Buffer.from('"')];
    const offset = bytes.indexOf(Buffer.concat(patterns), search);
    if (offset < 0) continue;
    const contentStart = offset + dataPrefix.length;
    search = contentStart + encoded.length;
    const binary = Buffer.from(image, 'base64');
    if (binary.toString('base64') !== image) continue;
    yield* text(start, contentStart);
    yield part(binary, true);
    start = search;
  }
  yield* text(start, bytes.length);
}

export function assertModelBodyParts(parts: readonly ModelBodyPart[], size: string): void {
  let total = 0n;
  if (!Array.isArray(parts) || !parts.length) throw new AgentError('model_body_archive_invalid');
  for (const part of parts) {
    if (
      !part ||
      typeof part.hash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(part.hash) ||
      !Number.isSafeInteger(part.size) ||
      part.size <= 0 ||
      typeof part.base64 !== 'boolean' ||
      (part.rawSize !== undefined &&
        (part.base64 ||
          !Number.isSafeInteger(part.rawSize) ||
          part.rawSize <= part.size ||
          part.rawSize > maxPart)) ||
      (!part.base64 && part.size > maxPart)
    )
      throw new AgentError('model_body_archive_invalid');
    const bytes = BigInt(part.rawSize ?? part.size);
    total += part.base64 ? ((bytes + 2n) / 3n) * 4n : bytes;
  }
  if (total !== BigInt(size)) throw new AgentError('model_body_archive_invalid');
}

/** Identify full Model requests independently of the Adapter. This grants no read or dispatch rights. */
export function archivedRequestImages(value: Json): string[] | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 4 ||
    typeof value.modelId !== 'string' ||
    typeof value.requestId !== 'string' ||
    !Array.isArray(value.tools) ||
    !Array.isArray(value.messages)
  )
    return;
  return value.messages.flatMap((message) =>
    message &&
    typeof message === 'object' &&
    !Array.isArray(message) &&
    Array.isArray(message.images)
      ? message.images.flatMap((image) =>
          image &&
          typeof image === 'object' &&
          !Array.isArray(image) &&
          typeof image.data === 'string' &&
          /^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
            ? [image.data]
            : [],
        )
      : [],
  );
}
