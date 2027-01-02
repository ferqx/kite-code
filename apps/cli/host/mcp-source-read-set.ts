import type { TuiMcpSourceReadSet } from '@kite-ai/ui/tui';

const invalid = () => Error('mcp_source_read_invalid');
export function sourceClosed(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const actual = Object.keys(value);
  if (actual.length !== keys.length || actual.some((key) => !keys.includes(key))) throw invalid();
  return value as Record<string, unknown>;
}
export const sourceId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export const sourceSha = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const sourceServerId = (value: unknown): value is string =>
  typeof value === 'string' && /^mcp-[a-f0-9]{64}$/.test(value);
export function parseMcpSourceIdentity(value: unknown) {
  const identity = sourceClosed(value, ['kind', 'pathDigest', 'rootIdentity']);
  if (
    !['user', 'workspace'].includes(typeof identity.kind === 'string' ? identity.kind : '') ||
    !sourceSha(identity.pathDigest) ||
    !sourceSha(identity.rootIdentity)
  )
    throw invalid();
  return identity;
}
/** This is the raw-source read-set, distinct from configuration selection. */
export function parseMcpSourceReadSet(value: unknown): TuiMcpSourceReadSet {
  const row = sourceClosed(value, [
    'scopeDigest',
    'user',
    'workspace',
    'approvalEtag',
    'bindingEtag',
    'variablesDigest',
  ]);
  const read = (part: unknown, kind: 'user' | 'workspace') => {
    const field = sourceClosed(part, ['identity', 'etag', 'error']);
    if (
      parseMcpSourceIdentity(field.identity).kind !== kind ||
      (field.etag !== null && !sourceSha(field.etag)) ||
      (field.error !== null && typeof field.error !== 'string')
    )
      throw invalid();
  };
  read(row.user, 'user');
  if (row.workspace !== null) read(row.workspace, 'workspace');
  if (
    !sourceSha(row.scopeDigest) ||
    !sourceSha(row.variablesDigest) ||
    (row.approvalEtag !== null && !sourceSha(row.approvalEtag)) ||
    (row.bindingEtag !== null && !sourceSha(row.bindingEtag))
  )
    throw invalid();
  return structuredClone(row) as unknown as TuiMcpSourceReadSet;
}
