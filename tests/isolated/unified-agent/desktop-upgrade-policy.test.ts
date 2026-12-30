import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  desktopBaseline as base,
  desktopSchemaDigest,
  planDesktopUpgrade as plan,
  verifyDesktopCoreBaseline,
} from '../../../packages/agent/src/maintenance/desktop-upgrade-policy';
import { backupVersion, desktopPrivateFormat } from '../../../packages/agent/src/maintenance/types';
import { Database } from '../../../packages/agent/src/storage/sqlite/driver';
import { currentSchema, schemaQuery } from '../../../packages/agent/src/storage/sqlite/migrations';

test('the 0.1.0 baseline freezes the reviewed Core prefix and original database identifiers', () => {
  const core = currentSchema();
  const migrations = core.migrations.slice(0, 27);
  expect(migrations.at(-1)?.id).toBe('0027-tool-review');
  expect(
    createHash('sha256')
      .update(migrations.map((m) => m.checksum).join(':'))
      .digest('hex'),
  ).toBe(base.coreChecksum);
  const db = new Database(':memory:');
  try {
    for (const migration of migrations) db.exec(migration.sql);
    const rows = db
      .query<{ type: string; name: string; tbl_name: string; sql: string | null }, []>(schemaQuery)
      .all();
    expect(desktopSchemaDigest(rows)).toBe(base.coreSchema);
  } finally {
    db.close(true);
  }
  expect(desktopPrivateFormat.applicationId).toBe(base.desktopApplication);
  expect(desktopPrivateFormat.userVersion).toBeGreaterThanOrEqual(base.desktopVersion);
  expect(backupVersion).toBeGreaterThanOrEqual(base.backupVersion);
  expect(base.traceVersion).toBe(1);
});

test('setup rejects a missing baseline or an archive with normalized SQL bytes', () => {
  const scripts = new Map(currentSchema().migrations.map((m) => [m.id, Buffer.from(m.sql)]));
  const check = () => verifyDesktopCoreBaseline((id) => scripts.get(id));
  expect(check).not.toThrow();
  const id = '0021-context-calibration';
  scripts.set(id, Buffer.from(scripts.get(id)!.toString().replaceAll('\r\n', '\n')));
  expect(check).toThrow('desktop_baseline_migration_changed');
  scripts.delete(id);
  expect(check).toThrow('desktop_baseline_migration_missing');
});

// Future releases are synthetic. No published compatibility or live migration is implied.
const b = { ...base, release: '0.2.0', coreChecksum: 'b'.repeat(64), coreSchema: 'c'.repeat(64) };
const c = { ...b, release: '0.3.0' };
const d = { ...c, release: '0.10.0', desktopVersion: 16, desktopSchema: 'd'.repeat(64) };
const releases = [base, b, c, d];
const edge = (from: string, to: string, id: string) => ({ from, to, id, lossless: true });
const up = [edge(base.release, b.release, 'core-up'), edge(c.release, d.release, 'private-up')];
const down = [
  edge(d.release, c.release, 'private-down'),
  edge(b.release, base.release, 'core-down'),
];
test('upgrade across unchanged releases, downgrade without data loss and upgrade again', () => {
  expect(plan(releases, up, base, b.release, 'upgrade').steps).toEqual(up.slice(0, 1));
  expect(plan(releases, up, base, d.release, 'upgrade').steps).toEqual(up);
  expect(plan(releases, [], c, b.release, 'downgrade').steps).toEqual([]);
  expect(plan(releases, down, d, base.release, 'downgrade').steps).toEqual(down);
  expect(plan(releases, [...down, ...up], base, d.release, 'upgrade').steps).toEqual(up);
});
test('unknown sources, older same-tag formats, incomplete paths and destructive reversals are refused', () => {
  for (const patch of [
    { release: '0.0.9' },
    { desktopVersion: 7 },
    { coreChecksum: '0'.repeat(64) },
    { traceVersion: 0 },
    { desktopSchema: '0'.repeat(64) },
    { traceSchema: '0'.repeat(64) },
    { semantics: 'unknown' },
  ])
    expect(() => plan(releases, up, { ...base, ...patch }, d.release, 'upgrade')).toThrow(
      'unsupported_desktop_format',
    );
  expect(() => plan(releases, up, base, '0.0.9', 'downgrade')).toThrow();
  expect(() => plan(releases, up.slice(1), base, d.release, 'upgrade')).toThrow();
  expect(() => plan(releases, [...up, ...up], base, d.release, 'upgrade')).toThrow();
  expect(() => plan(releases, down, d, base.release, 'upgrade')).toThrow();
  for (const intent of ['downgrade', 'rollback'] as const) {
    expect(() => plan(releases, up, d, base.release, intent)).toThrow();
    expect(() =>
      plan(
        releases,
        down.map((e) => ({ ...e, lossless: false })),
        d,
        base.release,
        intent,
      ),
    ).toThrow();
  }
});
