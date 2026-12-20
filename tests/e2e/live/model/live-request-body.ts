import { zstdDecompressSync } from 'node:zlib';
import { prepareModelRequest } from '@kite-ai/ai';

/** Observe a copy. The provider must still receive the original bytes and headers. */
export function liveRequestBody(init?: RequestInit) {
  return prepareModelRequest('decode', () => {
    const bytes = init?.body;
    if (typeof bytes === 'string')
      return { text: bytes, parsed: JSON.parse(bytes) as unknown, bytes: Buffer.byteLength(bytes) };
    if (!(bytes instanceof Uint8Array)) throw new Error('unsupported_wire_body');
    const json =
      new Headers(init?.headers).get('content-encoding') === 'zstd'
        ? zstdDecompressSync(bytes)
        : bytes;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(json);
    return { text, parsed: JSON.parse(text) as unknown, bytes: bytes.byteLength };
  });
}
