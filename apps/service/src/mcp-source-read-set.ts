import type { Json } from '@kite-ai/agent/extensions';

const object = (value: unknown): Record<string, Json> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : {};
const closed = (v: Record<string, Json>, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const hex = (v: Json | undefined) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export function validMcpSourceReadSet(value: unknown): boolean {
  const v = object(value);
  const read = (x: unknown, kind: string) => {
    const r = object(x),
      i = object(r.identity);
    return (
      closed(r, ['identity', 'etag', 'error']) &&
      closed(i, ['kind', 'pathDigest', 'rootIdentity']) &&
      i.kind === kind &&
      hex(i.pathDigest) &&
      hex(i.rootIdentity) &&
      (r.etag === null || hex(r.etag)) &&
      (r.error === null || typeof r.error === 'string')
    );
  };
  return (
    closed(v, [
      'scopeDigest',
      'user',
      'workspace',
      'approvalEtag',
      'bindingEtag',
      'variablesDigest',
    ]) &&
    hex(v.scopeDigest) &&
    hex(v.variablesDigest) &&
    read(v.user, 'user') &&
    (v.workspace === null || read(v.workspace, 'workspace')) &&
    (v.approvalEtag === null || hex(v.approvalEtag)) &&
    (v.bindingEtag === null || hex(v.bindingEtag))
  );
}
