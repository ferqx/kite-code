import { constants, zstdCompress } from 'node:zlib';
import { ModelRequestFormatError, prepareModelRequest } from '@kite-ai/ai';

export type CompressionSession = {
  readonly identityOnly: boolean;
  rejectCompression(): void;
};

// Keep only confirmed rejections. A normal binding leaves no entry after disposal.
export function createCompressionSessions() {
  const declined = new Set<string>();
  return (sessionId: string): CompressionSession => ({
    get identityOnly() {
      return declined.has(sessionId);
    },
    rejectCompression() {
      declined.add(sessionId);
    },
  });
}

function compressJSON(body: string) {
  return new Promise<Buffer>((resolve, reject) => {
    zstdCompress(
      Buffer.from(body),
      {
        params: { [constants.ZSTD_c_compressionLevel]: 3, [constants.ZSTD_c_windowLog]: 25 },
      },
      (error, result) => (error ? reject(error) : resolve(result)),
    );
  });
}

/** Only a local encoder failure or an explicit HTTP coding rejection permits identity fallback. */
export function modelRequestCompression(
  binding: { provider: string; protocol: string; baseURL: string },
  transport: typeof fetch,
  session: CompressionSession = createCompressionSessions()('local'),
  compress: (body: string) => Promise<Uint8Array> = compressJSON,
): typeof fetch {
  if (
    binding.provider !== 'openai' ||
    binding.protocol !== 'responses' ||
    !/^https:\/\/api\.openai\.com\/v1\/?$/.test(binding.baseURL)
  )
    return transport;
  return Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (
        url !== 'https://api.openai.com/v1/responses' ||
        init?.method !== 'POST' ||
        typeof init.body !== 'string' ||
        Buffer.byteLength(init.body) < 256 * 1024
      )
        return transport(input, init);
      init.signal?.throwIfAborted();
      const headers = prepareModelRequest('construct', () => new Headers(init.headers));
      if (headers.has('content-encoding')) return transport(input, init);
      const sendIdentity = async () => {
        init.signal?.throwIfAborted();
        const response = await transport(input, init);
        if (response.status !== 415 || response.redirected) return response;
        await response.body?.cancel().catch(() => {});
        init.signal?.throwIfAborted();
        throw new ModelRequestFormatError();
      };
      if (session.identityOnly) return sendIdentity();
      let body: Uint8Array;
      try {
        body = await compress(init.body);
      } catch {
        init.signal?.throwIfAborted();
        return transport(input, init);
      }
      init.signal?.throwIfAborted();
      if (body.byteLength >= Buffer.byteLength(init.body)) return transport(input, init);
      headers.set('content-encoding', 'zstd');
      headers.delete('content-length');
      const response = await transport(input, { ...init, headers, body: new Uint8Array(body) });
      // An unqualified 415 can concern the media type. Never infer rejection from error text.
      if (
        response.status !== 415 ||
        response.redirected ||
        response.headers.get('accept-encoding')?.trim().toLowerCase() !== 'identity'
      )
        return response;
      session.rejectCompression();
      await response.body?.cancel().catch(() => {});
      init.signal?.throwIfAborted();
      return sendIdentity();
    },
    { preconnect: transport.preconnect },
  ) as typeof fetch;
}
