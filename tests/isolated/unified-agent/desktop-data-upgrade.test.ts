import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { privateIndexes, privateSchemas } from '../../../apps/desktop/electron/private-data';
import { consumerSchema } from '../../../apps/service/src/trace-extensions/consumer-store';
import {
  prepareDesktopData,
  stageProgramData,
} from '../../../packages/agent/src/maintenance/desktop-upgrade';
import {
  migrateDesktopProfile as migrate,
  reconcileDesktopUpgrade,
} from '../../../packages/agent/src/maintenance/desktop-upgrade-journal';
import {
  desktopBaseline as base,
  desktopSchemaDigest,
} from '../../../packages/agent/src/maintenance/desktop-upgrade-policy';
import { databases } from '../../../packages/agent/src/maintenance/desktop-upgrade-sqlite';
import { acquireProfileAccess, selectProfile } from '../../../packages/agent/src/platform/profile';
import { currentSchema, schemaQuery } from '../../../packages/agent/src/storage/sqlite/migrations';
import {
  createPrivateText,
  privateDirectory,
  temporaryDirectory,
} from '../../fixtures/test-filesystem';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const hash = (sql: string) => createHash('sha256').update(sql).digest('hex');
const script = (sql: string) => ({ sql, sha256: hash(sql) });
function digest(db: DatabaseSync) {
  return desktopSchemaDigest(
    db.prepare(schemaQuery).all() as {
      type: string;
      name: string;
      tbl_name: string;
      sql: string | null;
    }[],
  );
}
function fixture() {
  const dataRoot = temporaryDirectory('kite-data-roundtrip-');
  roots.push(dataRoot);
  const profile = { dataRoot, profile: 'default' };
  const live = join(dataRoot, profile.profile);
  privateDirectory(live);
  createPrivateText(
    join(live, 'profile.json'),
    JSON.stringify({ formatMajor: 1, schemaChecksum: base.coreChecksum }),
  );
  function open(file: string) {
    const path = join(live, file);
    privateDirectory(dirname(path));
    createPrivateText(path, '');
    return new DatabaseSync(path);
  }
  const db = open(databases.core);
  const history = currentSchema().migrations.slice(0, 27);
  for (const m of history) {
    db.exec(m.sql);
    db.prepare('INSERT INTO schema_migration VALUES(?,?,?)').run(m.id, m.checksum, '2026-01-01');
  }
  db.exec("INSERT INTO storage_meta(singleton,store_id,format_major) VALUES(1,'store',1)");
  expect(digest(db)).toBe(base.coreSchema);
  const core = script('CREATE TABLE extra(id INTEGER PRIMARY KEY, note TEXT)');
  db.exec('BEGIN;' + core.sql);
  const mid = {
    ...base,
    release: '0.2.0',
    coreChecksum: hash([...history.map((m) => m.checksum), core.sha256].join(':')),
    coreSchema: digest(db),
  };
  db.exec('ROLLBACK');
  db.close();
  const trace = open(databases.trace);
  trace.exec(consumerSchema);
  expect(digest(trace)).toBe(base.traceSchema);
  trace.close();
  const ui = open(databases.desktop);
  for (const sql of [...privateSchemas, ...privateIndexes]) ui.exec(sql);
  ui.exec('PRAGMA user_version=15;PRAGMA application_id=1263888689');
  expect(digest(ui)).toBe(base.desktopSchema);
  const desktop = script('ALTER TABLE drafts ADD COLUMN extra TEXT');
  ui.exec('BEGIN;' + desktop.sql);
  const latest = { ...mid, release: '0.3.0', desktopVersion: 16, desktopSchema: digest(ui) };
  ui.exec('ROLLBACK');
  ui.close();
  const migrations = [
    { id: '0028-extra', from: base.release, to: mid.release, lossless: true, scripts: { core } },
    {
      id: '0028-extra',
      from: mid.release,
      to: base.release,
      lossless: true,
      scripts: { core: script('DROP TABLE extra') },
    },
    {
      id: 'draft-extra',
      from: mid.release,
      to: latest.release,
      lossless: true,
      scripts: { desktop },
    },
    {
      id: 'draft-extra',
      from: latest.release,
      to: mid.release,
      lossless: true,
      scripts: { desktop: script('ALTER TABLE drafts DROP COLUMN extra') },
    },
  ];
  const catalogue = { releases: [base, mid, latest], migrations };
  const up = {
    profile,
    catalogue,
    source: base,
    target: latest.release,
    intent: 'upgrade' as const,
  };
  const down = { ...up, source: latest, target: base.release, intent: 'downgrade' as const };
  const drafts = () => new DatabaseSync(join(live, databases.desktop));
  const bytes = () =>
    [...Object.values(databases), 'profile.json'].map((path) =>
      hash(readFileSync(join(live, path)).toString('base64')),
    );
  return { up, down, live, drafts, bytes };
}
test('same-format setup accepts empty profiles, checks real schemas and avoids staging', async () => {
  const { up, live, bytes } = fixture();
  const programs = { from: 'a'.repeat(64), to: 'b'.repeat(64) };
  const change = { ...programs, source: base.release, target: base.release };
  const original = bytes();
  const result = await migrate(
    { ...up, programs, programSource: base.release, target: base.release },
    () => {
      throw Error('unexpected staging');
    },
  );
  expect(result.changed).toBe(false);
  expect(bytes()).toEqual(original);
  const db = new DatabaseSync(join(live, databases.core));
  db.exec('CREATE TABLE drift(x)');
  db.close();
  await expect(stageProgramData(up.profile, change)).rejects.toThrow('schema_mismatch');
  for (const file of [...Object.values(databases), 'profile.json']) unlinkSync(join(live, file));
  expect((await stageProgramData(up.profile, change))?.changed).toBe(false);
});

test('newer work A, skip downgrade, older work B and skip upgrade preserve both', async () => {
  const { up, down, drafts } = fixture();
  const { source: _, ...automatic } = up;
  expect((await migrate(automatic)).changed).toBe(true);
  let db = drafts();
  db.exec("INSERT INTO drafts VALUES('a','store','w','s',1,'A',NULL)");
  db.close();
  const { source: __, ...reverse } = down;
  await migrate(reverse);
  db = drafts();
  db.exec("INSERT INTO drafts VALUES('b','store','w','s',1,'B')");
  db.close();
  await migrate(up);
  db = drafts();
  try {
    expect(db.prepare('SELECT content FROM drafts ORDER BY id').all()).toEqual([
      { content: 'A' },
      { content: 'B' },
    ]);
  } finally {
    db.close();
  }
}, 30000);
test('refuse actual data loss despite a declared reversible step', async () => {
  const { up, down, drafts, bytes } = fixture();
  await migrate(up);
  const db = drafts();
  db.exec("INSERT INTO drafts VALUES('a','store','w','s',1,'A','new-only')");
  db.close();
  const before = bytes();
  await expect(migrate(down)).rejects.toThrow('desktop_upgrade_data_loss');
  expect(bytes()).toEqual(before);
}, 30000);
test('busy owner, modified SQL and interrupted file publication never overwrite the source', async () => {
  const { up, bytes } = fixture();
  const before = bytes();
  const lease = acquireProfileAccess(up.profile);
  try {
    await expect(migrate(up)).rejects.toThrow();
  } finally {
    lease.lock.release();
  }
  await expect(
    migrate(up, (phase) => {
      if (phase === 'published:core.db') throw Error('disk full');
    }),
  ).rejects.toThrow('disk full');
  expect(bytes()).toEqual(before);
  expect(await reconcileDesktopUpgrade(up.profile)).toBe(false);
  up.catalogue.migrations[0]!.scripts.core!.sql += ' ';
  await expect(migrate(up)).rejects.toThrow('desktop_upgrade_script_changed');
  expect(bytes()).toEqual(before);
}, 30000);

for (const cut of [
  'saved:core.db',
  'published:desktop-private/data.sqlite',
  'published:profile.json',
]) {
  test('forced process death and cold start at ' + cut, async () => {
    const { up, bytes } = fixture();
    const before = bytes();
    const journal = join(selectProfile(up.profile).coordinationPath, 'desktop-upgrade.json');
    const module = join(
      import.meta.dir,
      '../../../packages/agent/src/maintenance/desktop-upgrade-journal.ts',
    );
    const child = Bun.spawn(
      [
        process.execPath,
        '-e',
        `import {migrateDesktopProfile} from ${JSON.stringify(module)};
await migrateDesktopProfile(${JSON.stringify(up)},async phase=>{
 if(phase===${JSON.stringify(cut)}){console.log('interrupt');await Bun.sleep(60000)}
});`,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    try {
      const message = await child.stdout.getReader().read();
      if (message.done) throw Error(await new Response(child.stderr).text());
      expect(new TextDecoder().decode(message.value).trim()).toBe('interrupt');
    } finally {
      child.kill('SIGKILL');
      await child.exited;
    }
    expect(existsSync(journal)).toBe(true);
    expect(() => acquireProfileAccess(up.profile)).toThrow(
      'desktop_upgrade_reconciliation_required',
    );
    await prepareDesktopData(up.profile);
    expect(bytes()).toEqual(before);
    expect(existsSync(journal)).toBe(false);
    await prepareDesktopData(up.profile);
    expect(bytes()).toEqual(before);
  }, 30000);
}
test('WAL-only writes survive checkpoint on the shadow, and schema drift is refused', async () => {
  const { up, drafts, live, bytes } = fixture();
  const path = join(live, databases.desktop);
  const db = drafts();
  db.exec(
    "PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;INSERT INTO drafts VALUES('a','store','w','s',1,'wal')",
  );
  const main = readFileSync(path),
    wal = readFileSync(path + '-wal');
  db.close();
  const { writeFileSync } = await import('node:fs');
  writeFileSync(path, main);
  createPrivateText(path + '-wal', wal);
  await migrate(up);
  const current = drafts();
  try {
    expect(current.prepare('SELECT content FROM drafts').get()?.content).toBe('wal');
    current.exec('CREATE TABLE unknown_version(x)');
  } finally {
    current.close();
  }
  const before = bytes();
  await expect(migrate({ ...up, source: up.catalogue.releases[2]! })).rejects.toThrow(
    'desktop_upgrade_schema_mismatch',
  );
  expect(bytes()).toEqual(before);
}, 30000);

test('a matching baseline validates without publishing, unknown source and changed live files stop publication', async () => {
  const { up, bytes, drafts } = fixture();
  const before = bytes();
  expect((await migrate({ ...up, target: base.release })).changed).toBe(false);
  expect(bytes()).toEqual(before);
  await expect(
    migrate(up, (phase) => {
      if (phase !== 'snapshot') return;
      const db = drafts();
      try {
        db.exec("INSERT INTO drafts VALUES('a','store','w','s',1,'late write')");
      } finally {
        db.close();
      }
    }),
  ).rejects.toThrow('desktop_upgrade_files_changed');
  const db = drafts();
  try {
    expect(db.prepare('SELECT content FROM drafts').get()?.content).toBe('late write');
    db.exec('PRAGMA user_version=14');
  } finally {
    db.close();
  }
  const current = bytes();
  const { source: _, ...automatic } = up;
  await expect(migrate(automatic)).rejects.toThrow('unsupported_desktop_format');
  expect(bytes()).toEqual(current);
}, 30000);
test('recovery keeps divergent user bytes and refuses to reopen a mixed profile', async () => {
  const { up, drafts, bytes } = fixture();
  let after: string[] = [];
  await expect(
    migrate(up, (phase) => {
      if (phase !== 'published:desktop-private/data.sqlite') return;
      const db = drafts();
      try {
        db.exec("INSERT INTO drafts VALUES('a','store','w','s',1,'changed',NULL)");
      } finally {
        db.close();
      }
      after = bytes();
      throw Error('interrupted');
    }),
  ).rejects.toThrow('desktop_upgrade_recovery_conflict');
  await expect(prepareDesktopData(up.profile)).rejects.toThrow('desktop_upgrade_recovery_conflict');
  expect(bytes()).toEqual(after);
  expect(() => acquireProfileAccess(up.profile)).toThrow('desktop_upgrade_reconciliation_required');
}, 30000);

const forward = { from: hash('older-program'), to: hash('latest-program') };
const backward = { from: forward.to, to: forward.from };
test('program selector commits only the matching candidate, reverse installs preserve both working periods', async () => {
  const { up, down, drafts, bytes } = fixture();
  const start = bytes();
  await migrate({ ...up, programs: forward });
  expect(() => acquireProfileAccess(up.profile)).toThrow('desktop_upgrade_reconciliation_required');
  await expect(reconcileDesktopUpgrade(up.profile, hash('foreign'))).rejects.toThrow(
    'desktop_upgrade_unknown_candidate',
  );
  // Death before publishing the program selector: original binary starts.
  await reconcileDesktopUpgrade(up.profile, forward.from);
  expect(bytes()).toEqual(start);
  await migrate({ ...up, programs: forward });
  await reconcileDesktopUpgrade(up.profile, forward.to);
  let db = drafts();
  db.exec("INSERT INTO drafts VALUES('a','store','w','s',1,'A',NULL)");
  db.close();
  const afterA = bytes();
  // A failed overwrite before registration must not consume A.
  await migrate({ ...down, programs: backward });
  await reconcileDesktopUpgrade(up.profile, backward.from);
  expect(bytes()).toEqual(afterA);
  await migrate({ ...down, programs: backward });
  await reconcileDesktopUpgrade(up.profile, backward.to);
  db = drafts();
  db.exec("INSERT INTO drafts VALUES('b','store','w','s',1,'B')");
  db.close();
  await migrate({ ...up, programs: forward });
  await reconcileDesktopUpgrade(up.profile, forward.to);
  db = drafts();
  try {
    expect(db.prepare('SELECT content FROM drafts ORDER BY id').all()).toEqual([
      { content: 'A' },
      { content: 'B' },
    ]);
    db.exec("UPDATE drafts SET extra='cannot downgrade' WHERE id='b'");
  } finally {
    db.close();
  }
  const current = bytes();
  await expect(migrate({ ...down, programs: backward, intent: 'rollback' })).rejects.toThrow(
    'desktop_upgrade_data_loss',
  );
  expect(bytes()).toEqual(current);
  acquireProfileAccess(up.profile).lock.release();
}, 90000);
test('startup failure before admission cancels a pending switch and after admission preserves new writes', async () => {
  const { up, down, bytes, drafts } = fixture();
  const start = bytes();
  await migrate({ ...up, programs: forward });
  const reverse = { ...down, programs: backward, intent: 'rollback' as const };
  const { source: _, ...automatic } = reverse;
  await migrate(automatic);
  expect(() => acquireProfileAccess(up.profile)).toThrow('desktop_upgrade_reconciliation_required');
  await reconcileDesktopUpgrade(up.profile, backward.to);
  expect(bytes()).toEqual(start);
  await migrate({ ...up, programs: forward });
  await reconcileDesktopUpgrade(up.profile, forward.to);
  const db = drafts();
  db.exec("INSERT INTO drafts VALUES('c','store','w','s',1,'after activation',NULL)");
  db.close();
  await migrate(automatic);
  await reconcileDesktopUpgrade(up.profile, backward.to);
  const old = drafts();
  try {
    expect(old.prepare('SELECT content FROM drafts').get()?.content).toBe('after activation');
  } finally {
    old.close();
  }
}, 60000);

test('restored profiles without a marker validate the database ledger and can roll back to no marker', async () => {
  const { up, live, drafts } = fixture();
  const marker = join(live, 'profile.json');
  unlinkSync(marker);
  const db = drafts();
  db.exec("INSERT INTO drafts VALUES('prior','store','w','s',1,'restored')");
  db.close();
  const { source: _, ...auto } = up;
  const files = Object.values(databases).map((file) => join(live, file));
  const before = files.map((file) => readFileSync(file));
  await migrate({ ...auto, programs: forward });
  expect(existsSync(marker)).toBe(true);
  await reconcileDesktopUpgrade(up.profile, forward.from);
  expect(existsSync(marker)).toBe(false);
  for (const [i, path] of files.entries()) expect(readFileSync(path).equals(before[i]!)).toBe(true);
  await migrate({ ...auto, programs: forward });
  await reconcileDesktopUpgrade(up.profile, forward.to);
  expect(JSON.parse(readFileSync(marker, 'utf8')).schemaChecksum).toBe(
    up.catalogue.releases[2]!.coreChecksum,
  );
  const current = drafts();
  try {
    expect(current.prepare('SELECT content FROM drafts').get()?.content).toBe('restored');
  } finally {
    current.close();
  }
}, 60000);
test('missing marker never bypasses a mismatched Core ledger or accepts an empty database', async () => {
  const { up, live } = fixture();
  const { source: _, ...auto } = up;
  unlinkSync(join(live, 'profile.json'));
  const path = join(live, databases.core);
  const db = new DatabaseSync(path);
  db.exec("UPDATE schema_migration SET checksum='bad' WHERE id='0001-baseline'");
  db.close();
  const before = readFileSync(path);
  await expect(migrate(auto)).rejects.toThrow('unsupported_desktop_format');
  expect(readFileSync(path).equals(before)).toBe(true);
  writeFileSync(path, '');
  await expect(migrate(auto)).rejects.toThrow();
  expect(readFileSync(path).length).toBe(0);
  expect(existsSync(join(live, 'profile.json'))).toBe(false);
}, 30000);
test('retention waits for a verified replacement, resumes retirement and preserves divergent backups', async () => {
  const { up, down, drafts } = fixture();
  const db = drafts();
  db.exec("INSERT INTO drafts VALUES('a','store','w','s',1,'preserve')");
  db.close();
  const check = () => {
    const live = drafts();
    try {
      expect(digest(live)).toBe(base.desktopSchema);
      expect(live.prepare('SELECT content FROM drafts').get()?.content).toBe('preserve');
    } finally {
      live.close();
    }
  };
  const expire = (path: string) => utimesSync(path, new Date(0), new Date(0));
  const first = dirname((await migrate(up)).backup!);
  const firstRecord = join(first, 'committed.json');
  expire(firstRecord);
  await migrate({ ...down, programs: backward });
  expect(existsSync(firstRecord)).toBe(true);
  await reconcileDesktopUpgrade(up.profile, backward.from);
  expect(existsSync(firstRecord)).toBe(true);
  const second = dirname((await migrate(down)).backup!);
  expect(existsSync(first)).toBe(false);
  check();
  const third = dirname((await migrate(up)).backup!);
  expect(existsSync(second)).toBe(true);
  const different = join(second, 'original', databases.core);
  writeFileSync(different, 'different');
  expire(join(second, 'committed.json'));
  renameSync(join(third, 'committed.json'), join(third, 'retiring.json'));
  unlinkSync(join(third, 'original', databases.core));
  expire(join(third, 'retiring.json'));
  const kept = dirname((await migrate(down)).backup!);
  expect(existsSync(third)).toBe(false);
  expect(readFileSync(different, 'utf8')).toBe('different');
  expect(existsSync(join(kept, 'original', databases.core))).toBe(true);
  check();
}, 90000);
