import { createHash } from 'node:crypto';

export const hash = (value: Uint8Array | string) =>
  createHash('sha256').update(value).digest('hex');

export function matchesAsset(bytes: Uint8Array, file: { bytes: number; sha256: string }) {
  return bytes.length === file.bytes && hash(bytes) === file.sha256;
}
