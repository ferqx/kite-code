import { ClientError } from './client-error';
import type { ForkSessionRequest } from './generated/api';
import { parseCursorSequence } from './sse';

export function forkSourceUpperSeq(boundary: ForkSessionRequest['boundary']): string | undefined {
  if (boundary === undefined) return undefined;
  if (boundary === null) return '0';
  const seq = parseCursorSequence(boundary.seq);
  if (boundary.before && seq === 0n) throw new ClientError('invalid_context_cursor');
  return String(boundary.before ? seq - 1n : seq);
}

// Standalone command receipts keep the closed format. A full SDK response also
// has a decoded report which must match the original receipt, including new fields.
export function validForkNamespaceReport(
  report: unknown,
  omitted: unknown,
  source: 'receipt' | 'response' = 'receipt',
): boolean {
  // A Store with no namespace plan reports omission without a per-namespace report.
  if (report === undefined) return omitted === true;
  if (typeof omitted !== 'boolean' || !Array.isArray(report)) return false;
  const seen = new Set<string>();
  let anyOmitted = false;
  for (const entry of report) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const row = entry as Record<string, unknown>;
    if (
      (source === 'receipt' && Object.keys(row).length !== 8) ||
      typeof row.extensionId !== 'string' ||
      !/^[A-Za-z0-9_.-]{1,128}$/.test(row.extensionId) ||
      typeof row.contentType !== 'string' ||
      row.contentType.length < 1 ||
      row.contentType.length > 512 ||
      !Number.isSafeInteger(row.contentVersion) ||
      Number(row.contentVersion) < 1 ||
      !(
        row.ruleVersion === null ||
        (typeof row.ruleVersion === 'string' &&
          row.ruleVersion.length > 0 &&
          row.ruleVersion.length <= 128)
      ) ||
      (row.mode !== 'copy' && row.mode !== 'rebuild' && row.mode !== 'omit') ||
      !['copied', 'rebuilt', 'omitted'].every(
        (key) => Number.isSafeInteger(row[key]) && Number(row[key]) >= 0,
      ) ||
      (row.mode !== 'copy' && row.copied !== 0) ||
      (row.mode !== 'rebuild' && row.rebuilt !== 0)
    )
      return false;
    const key = JSON.stringify([row.extensionId, row.contentType, row.contentVersion]);
    if (seen.has(key)) return false;
    seen.add(key);
    anyOmitted ||= Number(row.omitted) > 0;
  }
  return omitted === anyOmitted;
}
