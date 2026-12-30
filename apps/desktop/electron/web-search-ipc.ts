import type { NativeSearchRequest } from '../src/native-web-search-bridge';

const fail = (): never => {
  throw Error('invalid_native_request');
};
const row = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : fail();
const exact = (r: Record<string, unknown>, keys: string[]) => {
  if (Object.keys(r).some((k) => !keys.includes(k))) fail();
};
const ident = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(v);
export function validateSearchOperation(
  method: NativeSearchRequest['method'],
  input: Record<string, unknown>,
) {
  if (
    (method === 'webSearch.settings.save' || method === 'webSearch.settings.test') &&
    !ident(input.revision)
  )
    fail();
  if (
    method === 'webSearch.evidence' &&
    (!Number.isSafeInteger(input.viewSelection) || Number(input.viewSelection) < 1)
  )
    fail();
  if (method !== 'webSearch.settings.save') return;
  const draft = row(input.draft);
  exact(draft, ['mode', 'providerId', 'providers']);
  if (
    !['auto', 'disabled', 'provider'].includes(String(draft.mode)) ||
    !Array.isArray(draft.providers) ||
    draft.providers.length ||
    'credential' in input ||
    (draft.mode === 'provider'
      ? typeof draft.providerId !== 'string' || !/^bind-[0-9a-f]{64}$/.test(draft.providerId)
      : draft.providerId !== undefined)
  )
    fail();
}
