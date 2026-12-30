import { createHash } from 'node:crypto';
import { migrationIds } from '../storage/sqlite/migration-ids';

/** These release descriptors never grant permission to open a Store. */
export const desktopBaseline = Object.freeze({
  release: '0.1.0',
  coreMajor: 1,
  coreChecksum: 'c260e30e0663967131831ae58709f02b9b5a7f0568847b23bb1c0070dbc773d2',
  coreSchema: '3982b395949a8cc704cde4caec94b333d3ce76f7095709f6bc659d9277fb764c',
  desktopApplication: 1263888689,
  desktopVersion: 15,
  desktopSchema: '32b031b0122c0adc1b86e54acbcaa03439273b580cf554ef024de87f58213cae',
  traceVersion: 1,
  traceSchema: 'f9b9daef22ad276df7b44a2a29e3ee32572ceadce2e56cad3364cdd706b07197',
  backupVersion: 21,
  semantics: '0.1.0',
});

// Inspect the actual archived bytes. A clean checkout can otherwise differ from
// the reviewed working tree even when the SQL statements execute identically.
export function verifyDesktopCoreBaseline(read: (id: string) => Uint8Array | undefined) {
  const checksums = migrationIds.slice(0, 27).map((id) => {
    const bytes = read(id);
    if (!bytes) throw Error('desktop_baseline_migration_missing');
    return createHash('sha256').update(bytes).digest('hex');
  });
  if (
    createHash('sha256').update(checksums.join(':')).digest('hex') !== desktopBaseline.coreChecksum
  )
    throw Error('desktop_baseline_migration_changed');
}

/** Fingerprint inventory from schemaQuery in deterministic type/name order.
 * This index never substitutes for exact DDL and business validation. */
export function desktopSchemaDigest(
  rows: readonly {
    type: string;
    name: string;
    tbl_name: string;
    sql: string | null;
  }[],
) {
  const objects = rows.map((row) => [
    row.type,
    row.name,
    row.tbl_name,
    row.sql
      ?.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|\s+/gu, (token) => (token.trim() ? token : ' '))
      .trim(),
  ]);
  return createHash('sha256').update(JSON.stringify(objects)).digest('hex');
}

export type DesktopFormat = {
  readonly [K in Exclude<
    keyof typeof desktopBaseline,
    'release'
  >]: (typeof desktopBaseline)[K] extends number ? number : string;
};
export type DesktopRelease = DesktopFormat & { readonly release: string };
export type DesktopConversion = {
  readonly from: string;
  readonly to: string;
  readonly id: string;
  readonly lossless: boolean;
};

function sameFormat(a: DesktopFormat, b: DesktopFormat) {
  return (Object.keys(desktopBaseline) as (keyof typeof desktopBaseline)[]).every(
    (key) => key === 'release' || a[key] === b[key],
  );
}

function versionNumber(version: string) {
  if (!/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/u.test(version))
    throw Error('invalid_desktop_release');
  return version
    .split('.')
    .map(Number)
    .reduce((value, n) => value * 100000 + n, 0);
}

/** Validate the entire path before starting any conversion. Each release describes
 * its writable format, including non-DDL semantics. Reversal needs its own proof. */
export function planDesktopUpgrade(
  catalogue: readonly DesktopRelease[],
  conversions: readonly DesktopConversion[],
  installed: DesktopRelease,
  target: string,
  intent: 'upgrade' | 'downgrade' | 'rollback',
) {
  const baseline = catalogue[0];
  if (
    !baseline ||
    baseline.release !== desktopBaseline.release ||
    !sameFormat(baseline, desktopBaseline)
  )
    throw Error('invalid_desktop_baseline');
  for (let i = 1; i < catalogue.length; i++) {
    if (versionNumber(catalogue[i]!.release) <= versionNumber(catalogue[i - 1]!.release))
      throw Error('invalid_desktop_release_order');
  }
  const source = catalogue.findIndex((item) => item.release === installed.release);
  const dest = catalogue.findIndex((item) => item.release === target);
  if (source < 0 || dest < 0 || !sameFormat(installed, catalogue[source]!))
    throw Error('unsupported_desktop_format');
  if ((intent === 'upgrade' && dest < source) || (intent !== 'upgrade' && dest > source))
    throw Error('invalid_desktop_direction');
  const steps: DesktopConversion[] = [];
  if (sameFormat(installed, catalogue[dest]!)) return { target, steps };
  const direction = Math.sign(dest - source);
  for (let i = source; i !== dest; i += direction) {
    const from = catalogue[i]!,
      to = catalogue[i + direction]!;
    if (sameFormat(from, to)) continue;
    const matches = conversions.filter(
      (item) => item.from === from.release && item.to === to.release,
    );
    const step = matches[0];
    if (
      matches.length !== 1 ||
      !step?.id ||
      !step.lossless ||
      steps.some((entry) => entry.id === step.id)
    )
      throw Error('desktop_lossless_path_unavailable');
    steps.push(step);
  }
  return { target, steps };
}
