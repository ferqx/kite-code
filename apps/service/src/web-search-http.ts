export type SearchTransport = (url: string, init: RequestInit) => Promise<Response>;

export const maxResponseBytes = 2 * 1024 * 1024;
type SearchErrorCode =
  | 'search_provider_invalid'
  | 'search_credential_unavailable'
  | 'search_query_invalid'
  | 'search_query_too_long'
  | 'search_auth_failed'
  | 'search_payment_required'
  | 'search_forbidden'
  | 'search_rate_limited'
  | 'search_bad_request'
  | 'search_provider_unavailable'
  | 'search_redirect_refused'
  | 'search_invalid_response'
  | 'search_response_too_large'
  | 'search_network_error'
  | 'search_cancelled'
  | 'search_timeout'
  | 'search_not_performed'
  | 'search_failed'
  | 'search_incomplete';

export class WebSearchProviderError extends Error {
  readonly code: SearchErrorCode;
  readonly retrySafety: 'safe' | 'unknown' | 'unsafe';

  constructor(code: SearchErrorCode, retrySafety: 'safe' | 'unknown' | 'unsafe' = 'safe') {
    super(code);
    this.name = 'WebSearchProviderError';
    this.code = code;
    this.retrySafety = retrySafety;
  }
}

export function statusError(
  status: number,
  safety: 'unknown' | 'unsafe' = 'unknown',
): WebSearchProviderError {
  const codes: Partial<Record<number, SearchErrorCode>> = {
    400: 'search_bad_request',
    401: 'search_auth_failed',
    402: 'search_payment_required',
    403: 'search_forbidden',
    408: 'search_timeout',
    422: 'search_bad_request',
    429: 'search_rate_limited',
    504: 'search_timeout',
  };
  const code =
    status >= 300 && status < 400
      ? 'search_redirect_refused'
      : (codes[status] ?? 'search_provider_unavailable');
  return new WebSearchProviderError(code, safety);
}

export function invalidResponse(): never {
  throw new WebSearchProviderError('search_invalid_response', 'unknown');
}

export async function boundedJson(response: Response): Promise<unknown> {
  if (response.status !== 200) throw statusError(response.status);
  const length = response.headers.get('content-length');
  if (length !== null && Number(length) > maxResponseBytes)
    throw new WebSearchProviderError('search_response_too_large', 'unknown');
  if (!response.body) return invalidResponse();
  const reader = response.body.getReader();
  // A single bounded allocation also caps metadata if the server sends tiny chunks.
  const bytes = new Uint8Array(maxResponseBytes);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > maxResponseBytes)
        throw new WebSearchProviderError('search_response_too_large', 'unknown');
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
  } catch {
    return invalidResponse();
  }
}
