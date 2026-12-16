import { lstat, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { installedSkillIdPrefix, portableSkillMetadata, validSkillSlug } from './metadata';
import { publishSkill, readProjectSkills } from './publication';
import { resolveSkillSource } from './source';
import {
  checkBackup,
  fingerprint,
  type Package,
  recordInstall,
  sourceKey,
  statMaybe,
  type Target,
  upgrade,
  verified,
} from './state';

const usage = {
  commands: [
    'list',
    'inspect SOURCE',
    'install SOURCE',
    'verify NAME',
    'update SOURCE',
    'recover BACKUP',
  ],
  options: [
    '--scope user|project',
    '--name NAME',
    '--all',
    '--path SUBDIR',
    '--ref REF',
    '--from ORIGINAL',
    '--digest SHA256',
  ],
};
export function reason(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  const code = (error as NodeJS.ErrnoException)?.code;
  return /^[a-z][a-z0-9_]{1,80}$/.test(message)
    ? message
    : code && /^[A-Za-z_]{2,80}$/.test(code)
      ? code
      : 'skill_operation_failed';
}
function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}
async function list(target: Target) {
  if (target.project)
    return (await readProjectSkills(target.project)).map(({ id, path, enabled }) => ({
      id,
      path,
      enabled: enabled !== false,
    }));
  const st = await statMaybe(target.root);
  if (!st) return [];
  if (!st.isDirectory() || (await realpath(target.root)) !== target.root)
    throw Error('unsafe_directory');
  const items = [];
  for (const dir of await readdir(target.root, { withFileTypes: true })) {
    if (!dir.isDirectory() || !validSkillSlug(dir.name)) continue;
    const file = await statMaybe(join(target.root, dir.name, 'SKILL.md'));
    if (file?.isFile() && file.nlink === 1n)
      items.push({ id: installedSkillIdPrefix + dir.name, name: dir.name });
  }
  return items;
}

function summary(pkg: Package) {
  const doc = pkg.files.find((file) => file.path === 'SKILL.md');
  if (!doc || !validSkillSlug(pkg.name)) throw Error('invalid_skill');
  return {
    name: pkg.name,
    revision: pkg.revision,
    digest: fingerprint(pkg),
    files: pkg.files.length,
    preview: new TextDecoder().decode(doc.bytes.subarray(0, 1500)),
    truncated: doc.bytes.length > 1500,
  };
}

export async function runSkillCli(argv: string[]) {
  const { positionals, values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: true,
    options: {
      scope: { type: 'string', default: 'user' },
      'user-config': { type: 'string' },
      name: { type: 'string' },
      all: { type: 'boolean' },
      ref: { type: 'string' },
      path: { type: 'string' },
      from: { type: 'string' },
      digest: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help || !positionals.length) return { status: 'help', usage };
  const [command, source] = positionals;
  const scope = values.scope;
  if (
    !command ||
    !['user', 'project'].includes(scope) ||
    !['list', 'verify', 'install', 'update', 'inspect', 'recover'].includes(command) ||
    positionals.length !== (command === 'list' ? 1 : 2) ||
    (command !== 'list' && !source) ||
    (values.name !== undefined && !validSkillSlug(values.name)) ||
    (values.name && values.all) ||
    (values.from !== undefined && (command !== 'update' || !values.from)) ||
    (values.digest !== undefined && (!/^[a-f0-9]{64}$/.test(values.digest) || values.all)) ||
    (['list', 'verify'].includes(command) &&
      (values.path || values.ref || values.name || values.all)) ||
    (command === 'recover' &&
      (values.path || values.ref || values.all || source?.startsWith('https://')))
  )
    throw Error('invalid_arguments');
  const project = await realpath(process.cwd());
  const config = values['user-config'];
  let userRoot = join(homedir(), '.kite-code', 'skills');
  if (config !== undefined && scope === 'user' && command !== 'inspect') {
    if (
      !isAbsolute(config) ||
      !config.endsWith('.jsonc') ||
      !(await lstat(config)).isFile() ||
      relative(config, await realpath(config)) !== ''
    )
      throw Error('invalid_user_configuration');
    userRoot = join(dirname(config), 'skills');
  }
  const target: Target =
    scope === 'project'
      ? { root: join(project, '.agents', 'skills'), project }
      : { root: resolve(userRoot) };
  if (command === 'list') return { status: 'listed', scope, items: await list(target) };
  if (!source) throw Error('missing_source');
  if (command === 'verify')
    return { status: 'verified', scope, ...(await verified(target, source, values.digest)) };
  if (command === 'recover' && source.includes('://')) throw Error('local_backup_required');
  const packages = await resolveSkillSource({ source, path: values.path, ref: values.ref });
  const selected = packages.filter((pkg) => !values.name || pkg.name === values.name);
  if (!selected.length) throw Error('skill_not_found');
  const summaries = selected.map(summary);
  if (command === 'inspect') return { status: 'inspected', items: summaries };
  if (new Set(selected.map((p) => p.name)).size !== selected.length)
    throw Error('duplicate_skill_name');
  if (selected.length > 1 && !values.all) return { status: 'selection-required', items: summaries };
  if (values.digest && summaries[0]!.digest !== values.digest) throw Error('source_changed');
  const previous = values.from ? await resolveSkillSource({ source: values.from }) : undefined;
  const key = sourceKey(source, values.path);
  const results = [];
  for (const pkg of selected) {
    const { name, revision } = pkg;
    try {
      if (command === 'update') {
        const originals = previous?.filter((item) => item.name === name);
        if (originals && originals.length !== 1) throw Error('baseline_mismatch');
        if (values.from && !/^https:\/\//i.test(values.from)) {
          const base = await realpath(values.from);
          const live = await realpath(join(target.root, name));
          if (contains(base, live) || contains(live, base))
            throw Error('independent_baseline_required');
        }
        results.push({ ...(await upgrade(target, pkg, key, originals?.[0])), revision });
        continue;
      }
      if (command === 'recover') await checkBackup(target, source, pkg);
      const result = await publishSkill({ ...target, name, files: pkg.files });
      if (result.status === 'conflict') {
        results.push(result);
        continue;
      }
      const checked = await verified(target, name, fingerprint(pkg));
      const tracked =
        result.status === 'installed' && command === 'install'
          ? await recordInstall(target, name, checked.digest, key)
          : undefined;
      const doc = pkg.files.find((file) => file.path === 'SKILL.md')!;
      const { description } = portableSkillMetadata(doc.bytes, name);
      results.push({
        ...result,
        ...checked,
        revision,
        tracked,
        description,
        runtimeChecked: false,
      });
    } catch (error) {
      const { backup, destination } = error as { backup?: string; destination?: string };
      results.push({
        name,
        status: backup || destination ? 'check-required' : 'failed',
        reason: reason(error),
        backup,
        destination,
      });
    }
  }
  const passed = results.filter((r) =>
    ['installed', 'already-installed', 'updated'].includes(r.status),
  ).length;
  return {
    status: passed === results.length ? 'ok' : passed ? 'partial' : 'failed',
    scope,
    results,
  };
}
