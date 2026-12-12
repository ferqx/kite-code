import type { z } from 'zod';

export class HttpFailure extends Error {
  readonly code: string;
  readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 429 | 503;
  constructor(code: string, status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 429 | 503) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export function sessionExportQuery<T>(queries: Record<string, string[]>, schema: z.ZodType<T>): T {
  const raw: Record<string, unknown> = {};
  for (const [key, values] of Object.entries(queries)) {
    if (values.length !== 1) throw new HttpFailure('invalid_request', 400);
    const value = values[0]!;
    if (key === 'manifest') {
      if (new TextEncoder().encode(value).byteLength > 32768)
        throw new HttpFailure('request_too_large', 413);
      try {
        raw[key] = JSON.parse(value);
      } catch {
        throw new HttpFailure('invalid_request', 400);
      }
    } else raw[key] = ['limit', 'byteLimit', 'limitBytes'].includes(key) ? Number(value) : value;
  }
  const checked = schema.safeParse(raw);
  if (!checked.success) throw new HttpFailure('invalid_request', 400);
  return checked.data;
}
