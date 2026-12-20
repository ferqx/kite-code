import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { validSkillSlug } from './metadata';
import { moveOwnedDirectory } from './owned-directory';
import { publishSkill, readProjectSkills } from './publication';
import { readSkillDirectory } from './source';

export type Package = {
  name: string;
  files: { path: string; bytes: Uint8Array }[];
  revision?: string;
};
export type Target = { root: string; project?: string };
const sha = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export function fingerprint(pkg: Package) {
  const manifest = pkg.files
    .map((file) => [file.path, sha(file.bytes)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return sha(JSON.stringify(manifest));
}
export function sourceKey(source: string, path?: string) {
  return sha(
    JSON.stringify([source.startsWith('https://') ? source : resolve(source), path ?? '']),
  );
}
export async function statMaybe(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
async function directory(path: string) {
  const stat = await statMaybe(path);
  if (!stat?.isDirectory() || stat.isSymbolicLink() || relative(path, await realpath(path)) !== '')
    throw Error('unsafe_directory');
  return stat;
}
export async function registered(target: Target, name: string) {
  if (!target.project) return { id: `user-skill.${name}`, enabled: true };
  const destination = join(target.root, name);
  const entries = await readProjectSkills(target.project);
  const matches = entries.filter((entry) => {
    const resolved = resolve(target.project!, entry.path);
    return [destination, join(destination, 'SKILL.md')].some(
      (path) => relative(path, resolved) === '',
    );
  });
  if (
    matches.length > 1 ||
    entries.some(
      (entry) => entry !== matches[0] && (entry.id === name || entry.id === matches[0]?.id),
    )
  )
    throw Error('project_registration_conflict');
  return matches[0];
}
export async function verified(target: Target, name: string, expected?: string) {
  if (!validSkillSlug(name)) throw Error('invalid_name');
  const destination = join(target.root, name);
  await directory(target.root);
  const pkg = await readSkillDirectory(destination);
  const digest = fingerprint(pkg);
  if (pkg.name !== name || (expected && expected !== digest)) throw Error('verification_failed');
  const entry = await registered(target, name);
  if (!entry) throw Error('registration_missing');
  return {
    name,
    id: entry.id,
    destination,
    digest,
    files: pkg.files.length,
    verified: true,
    ...(entry.enabled === false ? { disabled: true } : {}),
  };
}

// Receipts are immutable and contain only hashes, never credentials or source URLs.
// A receipt is evidence of a previous copy, not permission to change it.
function history(target: Target) {
  return join(target.root, '.kite-install-history');
}
async function ensureHistory(target: Target) {
  await directory(target.root);
  const path = history(target);
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  await directory(path);
  return path;
}
function receipt(name: string, digest: string, key: string) {
  return [name, digest, key].join('.');
}

export async function recordInstall(target: Target, name: string, digest: string, key: string) {
  try {
    const path = join(await ensureHistory(target), receipt(name, digest, key));
    if (!(await statMaybe(path))) await writeFile(path, digest, { flag: 'wx', mode: 0o600 });
    return await hasReceipt(target, name, digest, key);
  } catch {
    return false;
  }
}
async function hasReceipt(target: Target, name: string, digest: string, key: string) {
  const dir = history(target);
  if (!(await statMaybe(dir))) return false;
  await directory(dir);
  const file = join(dir, receipt(name, digest, key));
  const stat = await statMaybe(file);
  return (
    !!stat?.isFile() &&
    stat.nlink === 1n &&
    stat.size === 64n &&
    (await readFile(file, 'utf8')) === digest
  );
}
async function configVersion(target: Target) {
  if (!target.project) return null;
  const file = join(target.project, '.kite-code', 'kite-code.jsonc');
  const parent = await statMaybe(dirname(file));
  if (parent && !parent.isDirectory()) throw Error('unsafe_config');
  const stat = await statMaybe(file);
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > 8n * 1024n * 1024n)
    throw Error('unsafe_config');
  return sha(await readFile(file));
}
async function requireOriginal(
  path: string,
  identity: { dev: bigint; ino: bigint },
  digest: string,
) {
  const stat = await directory(path);
  if (
    stat.dev !== identity.dev ||
    stat.ino !== identity.ino ||
    fingerprint(await readSkillDirectory(path)) !== digest
  )
    throw Error('concurrent_change');
}

// Never overwrite a competing directory on rollback. Restore through the same
// exclusive publisher, leaving the original backup available for inspection.
export async function upgrade(target: Target, next: Package, key: string, baseline?: Package) {
  const { name } = next;
  if (!validSkillSlug(name)) throw Error('invalid_name');
  const destination = join(target.root, name);
  const original = await directory(destination);
  const before = await readSkillDirectory(destination);
  const digest = fingerprint(before);
  const version = await configVersion(target);
  const entry = await registered(target, name);
  if (before.name !== name || !entry || entry.enabled === false)
    throw Error('registration_mismatch');
  if (baseline && (baseline.name !== name || fingerprint(baseline) !== digest))
    throw Error('baseline_mismatch');
  if (fingerprint(next) === digest)
    return { status: 'already-installed', ...(await verified(target, name, digest)) };
  if (!baseline && !(await hasReceipt(target, name, digest, key)))
    throw Error('local_changes_or_unknown_origin');
  const dir = await ensureHistory(target);
  const recovery = await mkdtemp(join(dir, `${name}-`));
  const backup = join(recovery, name);
  await writeFile(join(recovery, 'digest'), digest, { flag: 'wx', mode: 0o600 });
  await requireOriginal(destination, original, digest);
  if ((await configVersion(target)) !== version) throw Error('config_changed');
  moveOwnedDirectory(destination, backup, original);
  try {
    await requireOriginal(backup, original, digest);
    if ((await configVersion(target)) !== version) throw Error('config_changed');
    const result = await publishSkill({ root: target.root, ...next });
    if (result.status !== 'installed') throw Error('destination_changed');
    const checked = await verified(target, name, fingerprint(next));
    if ((await configVersion(target)) !== version) throw Error('config_changed');
    return {
      status: 'updated',
      ...checked,
      backup,
      tracked: await recordInstall(target, name, checked.digest, key),
    };
  } catch {
    let restored = false;
    try {
      await requireOriginal(backup, original, digest);
      if (!(await statMaybe(destination)) && (await configVersion(target)) === version) {
        const result = await publishSkill({ root: target.root, ...before });
        if (result.status === 'installed')
          restored = (await verified(target, name, digest)).verified;
      }
    } catch {
      /* Preserve the backup on any uncertainty. */
    }
    return { name, status: restored ? 'rolled-back' : 'check-required', backup, destination };
  }
}
export async function checkBackup(target: Target, source: string, pkg: Package) {
  const path = resolve(source);
  if (dirname(dirname(path)) !== history(target)) return;
  await directory(history(target));
  await directory(dirname(path));
  const file = join(dirname(path), 'digest');
  const st = await statMaybe(file);
  if (!st?.isFile() || st.size !== 64n || (await readFile(file, 'utf8')) !== fingerprint(pkg))
    throw Error('invalid_backup');
}
