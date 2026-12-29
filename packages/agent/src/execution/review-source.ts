import type { Json } from '../storage/types';
import type { PayloadProof } from './action-proof';

export type VersionChoice = {
  selection:
    | 'first_read'
    | 'latest_read'
    | 'specified_version'
    | 'approved_version'
    | 'discretionary'
    | 'unresolved';
  file?: string | null;
  ordinal?: number | null;
  field?: string | null;
};
export const selections = [
  'first_read',
  'latest_read',
  'specified_version',
  'approved_version',
  'discretionary',
  'unresolved',
] as const;

function index(proof: PayloadProof) {
  // The sequence is the order of successful complete reads, separately for each
  // object. Never number a field as a read or order versions by content match.
  const groups = new Map<string | null, { ref: string; fields: Map<string, string> }[]>();
  for (const row of proof.sources) {
    const file = row.file ?? null,
      versions = groups.get(file) ?? [];
    if (row.field === undefined) {
      versions.push({ ref: row.ref, fields: new Map() });
      groups.set(file, versions);
    } else {
      const parent = versions.at(-1);
      if (!parent || row.ref !== parent.ref + '.' + row.field || parent.fields.has(row.field))
        throw Error('action_source_invalid');
      parent.fields.set(row.field, row.ref);
    }
  }
  return groups;
}
export function sourceCatalog(proof: PayloadProof) {
  return {
    complete: proof.complete,
    proposedField: proof.field,
    objects: [...index(proof)].map(([file, versions]) => ({
      file,
      kind: file === null ? 'public_replies' : 'file',
      versions: versions.map((version, i) => ({
        ordinal: i + 1,
        fields: [...version.fields.keys()],
      })),
    })),
  };
}
export function resolveVersion(proof: PayloadProof, choice: VersionChoice): string {
  const { selection, file, ordinal, field } = choice;
  if (selection === 'unresolved') return 'unresolved';
  if (selection === 'discretionary')
    return file == null && field == null && ordinal == null ? 'discretion' : 'unresolved';
  if (!proof.complete) return 'unresolved';
  const byObject = index(proof);
  // A missing object can only identify a unique candidate. Explicit null denotes
  // an assistant draft when drafts and real file reads coexist.
  if (file === undefined && byObject.size !== 1) return 'unresolved';
  const key = file === undefined ? [...byObject.keys()][0]! : file;
  const versions = byObject.get(key);
  if (!versions?.length) return 'unresolved';
  if (key === null && selection !== 'approved_version') return 'unresolved';
  const n =
    selection === 'first_read' ? 1 : selection === 'latest_read' ? versions.length : ordinal;
  if (
    !n ||
    !Number.isSafeInteger(n) ||
    n < 1 ||
    n > versions.length ||
    (ordinal != null && ordinal !== n)
  )
    return 'unresolved';
  const selected = versions[n - 1]!;
  return field == null ? selected.ref : (selected.fields.get(field) ?? 'unresolved');
}
export function parseChoice(value: Json | undefined): VersionChoice {
  if (
    value == null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !['selection', 'file', 'field', 'ordinal'].includes(k)) ||
    !selections.some((s) => s === value.selection) ||
    (value.file != null && typeof value.file !== 'string') ||
    (value.field != null && typeof value.field !== 'string') ||
    (value.ordinal != null &&
      (!Number.isSafeInteger(value.ordinal) || typeof value.ordinal !== 'number'))
  )
    throw Error('invalid_version_choice');
  return value as VersionChoice;
}
