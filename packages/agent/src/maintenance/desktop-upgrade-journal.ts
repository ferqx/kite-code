import { randomUUID } from 'node:crypto';
import {
  lstatSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { assertLiveLock } from '../platform/locks';
import {
  acquireProfileUpgradeAccess,
  type ProfileAccess,
  type ProfileOptions,
  upgradeJournalName,
} from '../platform/profile';
import { defaultWindowsPathSecurity } from '../platform/windows-path-security';
import { type DesktopRelease, planDesktopUpgrade } from './desktop-upgrade-policy';
import {
  convertStagedDatabases,
  databases,
  identifySource,
  type UpgradeCatalogue,
  validateDesktopDatabases,
} from './desktop-upgrade-sqlite';
import {
  closePrivate,
  copyAssetFile,
  fingerprint,
  maintenanceResourcesClosed,
  movePrivateEntry,
  openPrivate,
  privateDirectory,
  retainMaintenanceLease,
  syncDirectory,
  syncFile,
  withMaintenanceResources,
} from './files';

const marker = 'profile.json';
const paths = [
  ...Object.values(databases).flatMap((file) =>
    ['-wal', '-shm', '-journal', ''].map((s) => file + s),
  ),
  marker,
];
type Inventory = Record<string, string | null>;
export type ProgramPair = { from: string; to: string };
function validPair(pair: ProgramPair) {
  return (
    pair &&
    typeof pair.from === 'string' &&
    typeof pair.to === 'string' &&
    /^[a-f0-9]{64}$/u.test(pair.from) &&
    /^[a-f0-9]{64}$/u.test(pair.to) &&
    pair.from !== pair.to
  );
}
type Journal = {
  programs?: ProgramPair;
  id: string;
  profile: string;
  before: Inventory;
  after: Inventory;
  storeId: string;
  source: string;
  target: string;
};
const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const digest = (path: string) => (exists(path) ? fingerprint(path).sha256 : null);
const inventory = (root: string): Inventory =>
  Object.fromEntries(paths.map((file) => [file, digest(join(root, file))]));
function assertInventory(root: string, expected: Inventory) {
  for (const path of paths)
    if (digest(join(root, path)) !== expected[path]) throw Error('desktop_upgrade_files_changed');
}
function readRecord(path: string) {
  const fd = openPrivate(path);
  try {
    if (lstatSync(path).size > 65536) throw Error('desktop_upgrade_record_invalid');
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closePrivate(fd);
  }
}
function writeRecord(path: string, value: unknown) {
  const temp = join(dirname(path), randomUUID() + '.tmp');
  const security = defaultWindowsPathSecurity();
  if (security) security.writePrivateFile(temp, Buffer.from(JSON.stringify(value)));
  else writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  syncFile(temp);
  movePrivateEntry(temp, path);
  syncDirectory(dirname(path));
}
function move(from: string, to: string) {
  if (exists(to)) throw Error('desktop_upgrade_destination_occupied');
  movePrivateEntry(from, to);
  syncDirectory(dirname(to));
  if (dirname(from) !== dirname(to)) syncDirectory(dirname(from));
}
function assertLease(profile: ProfileAccess) {
  assertLiveLock(profile.lock, join(profile.coordinationPath, 'profile-use.lock'), 'exclusive');
}
function validInventory(row: Inventory, markerOptional = false) {
  return (
    row &&
    Object.keys(row).length === paths.length &&
    paths.every(
      (file) =>
        Object.hasOwn(row, file) &&
        (row[file] === null ||
          (typeof row[file] === 'string' && /^[a-f0-9]{64}$/u.test(row[file]!))),
    ) &&
    !!row[databases.core] &&
    (markerOptional || !!row[marker])
  );
}
function workspace(profile: ProfileAccess, id: string) {
  return join(profile.coordinationPath, `upgrade-${id}`);
}

const operationId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const retentionMs = 7 * 24 * 60 * 60 * 1000;

// Walk only our closed, fixed inventory. Never recurse into an unknown path.
// A retirement receipt survives process death until the final file is gone.
function retireWorkspace(root: string, row: Journal, receipt: string) {
  const entries = readdirSync(root);
  if (
    entries.some(
      (name) => ![receipt, 'ready.json', 'candidate', 'original', 'discarded'].includes(name),
    )
  )
    return;
  const files: string[] = [],
    dirs: string[] = [];
  for (const name of ['candidate', 'original', 'discarded']) {
    const dir = join(root, name);
    if (!exists(dir)) continue;
    privateDirectory(dir);
    const expected = name === 'original' ? row.before : row.after;
    const verify = (parent: string, prefix: string) => {
      for (const entry of readdirSync(parent)) {
        const file = prefix + entry,
          path = join(parent, entry);
        if (!prefix && (entry === 'desktop-private' || entry === 'trace')) {
          privateDirectory(path);
          verify(path, entry + '/');
        } else {
          if (!paths.includes(file) || !expected[file] || digest(path) !== expected[file])
            throw Error('desktop_upgrade_retention_conflict');
          files.push(path);
        }
      }
      dirs.push(parent);
    };
    verify(dir, '');
  }
  const ready = join(root, 'ready.json');
  if (exists(ready)) {
    const data = readRecord(ready);
    if (data?.id !== row.id || data?.target !== row.programs?.to) return;
    files.push(ready);
  }
  const retiring = join(root, 'retiring.json');
  if (receipt !== 'retiring.json') move(join(root, receipt), retiring);
  for (const path of files) unlinkSync(path);
  for (const path of dirs) rmdirSync(path);
  unlinkSync(retiring);
  rmdirSync(root);
}

function pruneHistory(profile: ProfileAccess, storeId: string, keep: string) {
  assertLease(profile);
  if (!maintenanceResourcesClosed() || exists(join(profile.coordinationPath, upgradeJournalName)))
    return;
  // Only after a newer verified original exists. Cleanup cannot invalidate a committed switch.
  const cutoff = Date.now() - retentionMs;
  for (const name of readdirSync(profile.coordinationPath)) {
    const id = name.slice('upgrade-'.length);
    if (!name.startsWith('upgrade-') || !operationId.test(id) || id === keep) continue;
    try {
      const root = privateDirectory(workspace(profile, id));
      const receipt = ['committed.json', 'reverted.json', 'retiring.json'].find((file) =>
        exists(join(root, file)),
      );
      if (!receipt) continue;
      const path = join(root, receipt);
      if (lstatSync(path).mtimeMs > cutoff) continue;
      const row = readRecord(path) as Journal;
      if (
        row?.id !== id ||
        row.profile !== profile.profileAccessKey ||
        row.storeId !== storeId ||
        !validInventory(row.before, true) ||
        !validInventory(row.after)
      )
        continue;
      retireWorkspace(root, row, receipt);
    } catch (error) {
      if (!maintenanceResourcesClosed()) throw error;
      // Busy, unrecognised or divergent history stays on disk for inspection/retry.
    }
  }
}

function commit(profile: ProfileAccess, path: string, root: string, row: Journal) {
  move(path, join(root, 'committed.json'));
  try {
    pruneHistory(profile, row.storeId, row.id);
  } catch (error) {
    if (!maintenanceResourcesClosed()) throw error;
  }
}

// A visible journal means no consumer has been admitted yet. Never replace a
// file whose bytes are neither the original nor this operation's candidate.
function recover(profile: ProfileAccess, candidate?: string, next?: ProgramPair) {
  assertLease(profile);
  const path = join(profile.coordinationPath, upgradeJournalName);
  if (!exists(path)) return false;
  const row = readRecord(path) as Journal;
  if (
    !row ||
    row.profile !== profile.profileAccessKey ||
    typeof row.id !== 'string' ||
    !operationId.test(row.id) ||
    !validInventory(row.before, true) ||
    !validInventory(row.after)
  )
    throw Error('desktop_upgrade_record_invalid');
  const root = privateDirectory(workspace(profile, row.id));
  const backup = privateDirectory(join(root, 'original'));

  privateDirectory(profile.profilePath);
  for (const file of Object.values(databases)) {
    for (const base of [profile.profilePath, backup]) {
      const parent = dirname(join(base, file));
      if (exists(parent)) privateDirectory(parent);
    }
  }
  // Both filesets must be complete before the selected program may open the live profile.
  // An interrupted publication has no ready receipt and always restores the source.
  if (row.programs) {
    if (!validPair(row.programs)) throw Error('desktop_upgrade_record_invalid');
    const ready = join(root, 'ready.json');
    if (exists(ready)) {
      if (candidate !== row.programs.from && candidate !== row.programs.to)
        throw Error('desktop_upgrade_unknown_candidate');
      const receipt = readRecord(ready);
      if (receipt?.id !== row.id || receipt?.target !== row.programs.to)
        throw Error('desktop_upgrade_record_invalid');
      if (candidate === row.programs.to) {
        assertInventory(profile.profilePath, row.after);
        assertInventory(backup, row.before);
        // The program selector has not moved back yet. Keep both possible
        // outcomes recoverable until a selected executable actually opens.
        if (next?.to === row.programs.from) return { storeId: row.storeId };
        commit(profile, path, root, row);
        return true;
      }
    }
  }
  const discarded = privateDirectory(join(root, 'discarded'), true);
  const restore = [];
  for (const file of paths) {
    const current = join(profile.profilePath, file),
      saved = join(backup, file);
    const actual = digest(current),
      before = row.before[file],
      after = row.after[file];
    if (actual === before) continue;
    if ((actual !== null && actual !== after) || digest(saved) !== before)
      throw Error('desktop_upgrade_recovery_conflict');
    restore.push({ file, current, saved, actual, before });
  }
  for (const { file, current, saved, actual, before } of restore) {
    if (actual !== null) {
      const dest = join(discarded, file);
      privateDirectory(dirname(dest), true);
      move(current, dest);
    }
    if (before !== null) move(saved, current);
  }
  assertInventory(profile.profilePath, row.before);
  move(path, join(root, 'reverted.json'));
  return true;
}

async function withExclusive<T>(
  options: ProfileOptions,
  work: (profile: ProfileAccess) => Promise<T>,
) {
  return withMaintenanceResources(async () => {
    const profile = acquireProfileUpgradeAccess(options);
    retainMaintenanceLease(profile.lock);
    try {
      return await work(profile);
    } finally {
      if (maintenanceResourcesClosed()) profile.lock.release();
    }
  });
}
export function reconcileDesktopUpgrade(profile: ProfileOptions, candidate?: string) {
  return withExclusive(profile, async (access) => recover(access, candidate));
}

export type MigrationRequest = {
  programs?: ProgramPair;
  programSource?: string;
  profile: ProfileOptions;
  catalogue: UpgradeCatalogue;
  source?: DesktopRelease;
  target: string;
  intent: 'upgrade' | 'downgrade' | 'rollback';
  signal?: AbortSignal;
};

export async function migrateDesktopProfile(
  input: MigrationRequest,
  observe?: (phase: string) => void | Promise<void>,
) {
  const { profile, catalogue, target, intent, signal, programs } = input;
  if (programs && !validPair(programs)) throw Error('desktop_upgrade_unknown_candidate');
  if (input.source)
    planDesktopUpgrade(catalogue.releases, catalogue.migrations, input.source, target, intent);
  return withExclusive(profile, async (access) => {
    const pending = recover(access, programs?.from, programs);
    if (typeof pending === 'object') return { changed: true, storeId: pending.storeId };
    const live = privateDirectory(access.profilePath);
    for (const file of Object.values(databases)) {
      const parent = dirname(join(live, file));
      if (exists(parent)) privateDirectory(parent);
    }
    const before = inventory(live);
    if (programs && paths.every((file) => before[file] === null)) return { changed: false };
    if (!validInventory(before, true)) throw Error('desktop_upgrade_incomplete_profile');
    for (const file of Object.values(databases)) {
      if (!before[file] && ['-wal', '-shm', '-journal'].some((s) => before[file + s]))
        throw Error('desktop_upgrade_orphan_sidecar');
    }
    const identity = before[marker] ? readRecord(join(live, marker)) : undefined;
    if (
      before[marker] &&
      (!identity ||
        !catalogue.releases.some(
          (r) => r.coreMajor === identity.formatMajor && r.coreChecksum === identity.schemaChecksum,
        ) ||
        Object.keys(identity).length !== 2)
    )
      throw Error('desktop_upgrade_profile_mismatch');
    signal?.throwIfAborted();
    // With no sidecars and identical formats, validate in place under EX without a scratch copy.
    const sourceRelease = catalogue.releases.find((r) => r.release === input.programSource);
    if (
      programs &&
      sourceRelease &&
      (!identity ||
        (identity.formatMajor === sourceRelease.coreMajor &&
          identity.schemaChecksum === sourceRelease.coreChecksum)) &&
      Object.values(databases).every((file) =>
        ['-wal', '-shm', '-journal'].every((suffix) => !before[file + suffix]),
      ) &&
      !planDesktopUpgrade(catalogue.releases, catalogue.migrations, sourceRelease, target, intent)
        .steps.length
    ) {
      const result = validateDesktopDatabases(live, sourceRelease);
      return { changed: false, storeId: result };
    }
    const size = paths.reduce(
      (sum, file) => sum + (before[file] ? lstatSync(join(live, file), { bigint: true }).size : 0n),
      0n,
    );
    const disk = statfsSync(access.coordinationPath, { bigint: true });
    if (disk.bavail * disk.bsize < size * 2n + 8388608n)
      throw Error('desktop_upgrade_space_required');
    signal?.throwIfAborted();
    const id = randomUUID(),
      root = workspace(access, id);
    if (exists(root)) throw Error('desktop_upgrade_destination_occupied');
    privateDirectory(root, true);
    syncDirectory(access.coordinationPath);
    const stage = privateDirectory(join(root, 'candidate'), true);
    const backup = privateDirectory(join(root, 'original'), true);
    const journal = join(access.coordinationPath, upgradeJournalName);
    let published = false;
    try {
      for (const file of paths) {
        if (!before[file] || file === marker || file.endsWith('-shm')) continue;
        await copyAssetFile(join(live, file), join(stage, file), signal);
      }
      await observe?.('snapshot');
      const source = input.source ?? identifySource(stage, catalogue, identity, target);
      if (
        identity &&
        (identity.formatMajor !== source.coreMajor ||
          identity.schemaChecksum !== source.coreChecksum)
      )
        throw Error('desktop_upgrade_profile_mismatch');
      const plan = planDesktopUpgrade(
        catalogue.releases,
        catalogue.migrations,
        source,
        target,
        intent,
      );
      const result = convertStagedDatabases(stage, catalogue, source, target, intent);
      if (!plan.steps.length) return { changed: false, storeId: result.storeId };
      const destination = catalogue.releases.find((r) => r.release === target)!;
      writeRecord(join(stage, marker), {
        formatMajor: destination.coreMajor,
        schemaChecksum: destination.coreChecksum,
      });
      for (const file of Object.values(databases)) {
        if (exists(join(stage, file))) syncFile(join(stage, file));
      }
      const after = inventory(stage);
      if (
        !validInventory(after) ||
        paths.some((file) => file !== marker && file.includes('.db-') && after[file]) ||
        paths.some((file) => file.includes('.sqlite-') && after[file])
      )
        throw Error('desktop_upgrade_incomplete_snapshot');
      for (const file of paths)
        if (before[file]) privateDirectory(dirname(join(backup, file)), true);
      syncDirectory(backup);
      syncDirectory(stage);
      syncDirectory(root);
      signal?.throwIfAborted();
      assertLease(access);
      assertInventory(live, before);
      const record = {
        id,
        profile: access.profileAccessKey,
        programs,
        source: source.release,
        target,
        before,
        after,
        ...result,
      };
      try {
        writeRecord(journal, record);
        published = true;
        await observe?.('prepared');
        for (const file of paths) {
          signal?.throwIfAborted();
          if (before[file]) move(join(live, file), join(backup, file));
          if (before[file]) await observe?.('saved:' + file);
          if (after[file]) move(join(stage, file), join(live, file));
          if (after[file]) await observe?.('published:' + file);
        }
        assertLease(access);
        assertInventory(live, after);
        assertInventory(backup, before);
        signal?.throwIfAborted();
        if (programs) {
          writeRecord(join(root, 'ready.json'), { id, target: programs.to });
          await observe?.('awaiting-selector');
        } else commit(access, journal, root, record);
        return { changed: true, storeId: result.storeId, backup };
      } catch (error) {
        if (maintenanceResourcesClosed() && exists(journal))
          recover(access, programs?.from, programs);
        throw error;
      }
    } finally {
      if (!published && maintenanceResourcesClosed() && !exists(journal)) {
        for (const file of paths) {
          const path = join(stage, file);
          if (exists(path)) {
            fingerprint(path);
            unlinkSync(path);
          }
        }
        for (const path of [
          join(stage, 'desktop-private'),
          join(stage, 'trace'),
          stage,
          join(backup, 'desktop-private'),
          join(backup, 'trace'),
          backup,
          root,
        ]) {
          if (exists(path)) rmdirSync(privateDirectory(path));
        }
      }
    }
  });
}
