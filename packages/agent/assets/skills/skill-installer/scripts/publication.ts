import {
  type BigIntStats,
  constants,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { applyEdits, modify, type ParseError, parse, visit } from 'jsonc-parser';
import { documentBytes, fileLimit, registerSkillSnapshotPath, snapshotBytes } from './limits';
import { portableSkillDescription, validSkillSlug } from './metadata';
import { moveOwnedDirectory } from './owned-directory';

type InstallResult = { status: 'installed' | 'already-installed'; name: string };
const documentName = 'SKILL.md';
type SnapshotFile = { path: string; contents: string | Uint8Array };
type ErrorCode =
  | 'invalid_skill_marketplace_selection'
  | 'skill_marketplace_invalid_snapshot'
  | 'skill_marketplace_unsafe_directory'
  | 'skill_marketplace_target_occupied'
  | 'skill_marketplace_reserved_name'
  | 'skill_marketplace_install_failed'
  | 'skill_marketplace_version_changed'
  | 'skill_marketplace_uninstall_failed';

export class InstallationError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

export type Directory = { path: string; stat: BigIntStats };

export async function statIfPresent(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function checkDirectory(path: string, expected?: BigIntStats): Promise<Directory> {
  const stat = await statIfPresent(path);
  if (
    !stat?.isDirectory() ||
    stat.isSymbolicLink() ||
    relative(path, await realpath(path)) !== '' ||
    (expected && (stat.dev !== expected.dev || stat.ino !== expected.ino))
  )
    throw new InstallationError('skill_marketplace_unsafe_directory');
  return { path, stat };
}

async function ensureDirectory(path: string): Promise<Directory> {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return checkDirectory(path);
}

export async function userDirectoryPaths(root: string) {
  // The host selects the user root. Canonicalize its trusted home ancestor, then
  // create only the fixed application and skill directories below that ancestor.
  const configuration = dirname(root);
  const home = await realpath(dirname(configuration));
  const parent = join(home, basename(configuration));
  return { parent, skills: join(parent, basename(root)) };
}

export async function userDirectories(root: string) {
  const paths = await userDirectoryPaths(root);
  const parent = await ensureDirectory(paths.parent);
  const skills = await ensureDirectory(paths.skills);
  return { parent, skills };
}

export async function checkRoot({ parent, skills }: Awaited<ReturnType<typeof userDirectories>>) {
  await checkDirectory(parent.path, parent.stat);
  await checkDirectory(skills.path, skills.stat);
}

async function removeOwnedDirectory(
  root: Awaited<ReturnType<typeof userDirectories>>,
  directory: Directory,
) {
  await checkRoot(root);
  await checkDirectory(directory.path, directory.stat);
  await rm(directory.path, { recursive: true });
}

async function occupied(path: string): Promise<boolean> {
  const stat = await statIfPresent(path);
  if (!stat) return false;
  if (stat.isDirectory() && !stat.isSymbolicLink() && relative(path, await realpath(path)) === '') {
    const document = await statIfPresent(join(path, documentName));
    if (document?.isFile() && document.nlink === 1n && document.size > 0) return true;
  }
  throw new InstallationError('skill_marketplace_target_occupied');
}

async function stageSnapshot(stage: Directory, files: SnapshotFile[], signal?: AbortSignal) {
  const directories = new Set<string>();
  for (const { path, contents } of files) {
    signal?.throwIfAborted();
    await checkDirectory(stage.path, stage.stat);
    const parts = path.split('/');
    for (let index = 1; index < parts.length; index++) {
      const directory = join(stage.path, ...parts.slice(0, index));
      if (directories.has(directory)) continue;
      await mkdir(directory, { mode: 0o700 });
      directories.add(directory);
    }
    await writeFile(join(stage.path, ...parts), contents, { flag: 'wx', mode: 0o600 });
  }
}

export async function publishSnapshot(
  root: Awaited<ReturnType<typeof userDirectories>>,
  name: string,
  files: SnapshotFile[],
  signal?: AbortSignal,
  check?: () => void,
  commit?: (target: Directory) => Promise<void>,
): Promise<InstallResult> {
  await checkRoot(root);
  signal?.throwIfAborted();
  check?.();
  const stage = await checkDirectory(await mkdtemp(join(root.skills.path, '.install-')));
  const destination = join(root.skills.path, name);
  try {
    await stageSnapshot(stage, files, signal);
    const entries = (await readdir(stage.path)).filter((entry) => entry !== documentName);
    await checkRoot(root);
    await checkDirectory(stage.path, stage.stat);
    signal?.throwIfAborted();
    try {
      check?.();
      await mkdir(destination, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (await occupied(destination)) return { status: 'already-installed', name };
      throw new InstallationError('skill_marketplace_target_occupied');
    }
    const target = await checkDirectory(destination);
    try {
      // The exclusive reservation never replaces an existing directory. Readers
      // can only discover the skill once its complete entrypoint is published.
      for (const entry of [...entries, documentName]) {
        await checkRoot(root);
        await checkDirectory(stage.path, stage.stat);
        await checkDirectory(target.path, target.stat);
        const output = join(target.path, entry);
        if (await statIfPresent(output))
          throw new InstallationError('skill_marketplace_target_occupied');
        signal?.throwIfAborted();
        check?.();
        await rename(join(stage.path, entry), output);
      }
    } catch (error) {
      if (
        !(error instanceof InstallationError && error.code === 'skill_marketplace_target_occupied')
      )
        await removeOwnedDirectory(root, target).catch(() => {});
      throw error;
    }
    // A failed registration needs a separate identity-checked rollback. Never enter
    // partial-snapshot cleanup after the complete document has been committed.
    await commit?.(target);
    return { status: 'installed', name };
  } finally {
    await removeOwnedDirectory(root, stage).catch(() => {});
  }
}

type ProjectSkill = { id: string; path: string; enabled?: boolean };

function readConfig(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return { text: '{}', etag: 'absent', mode: 0o600 };
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > 1048576n)
    throw Error('unsafe_project_configuration');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    readFileSync(path),
  );
  const after = lstatSync(path, { bigint: true });
  if (stat.dev !== after.dev || stat.ino !== after.ino || stat.ctimeNs !== after.ctimeNs)
    throw Error('configuration_conflict');
  return {
    text,
    etag: [stat.dev, stat.ino, stat.mtimeNs, text].join(':'),
    mode: Number(stat.mode & 0o777n),
  };
}

// Some Windows sandboxes prohibit hard links even inside a writable workspace.
// COPYFILE_EXCL still refuses an occupied name. Always verify the final bytes.
function reserveConfig(source: string, target: string) {
  try {
    linkSync(source, target);
  } catch (error) {
    if (!['EPERM', 'EOPNOTSUPP', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? ''))
      throw error;
    copyFileSync(source, target, constants.COPYFILE_EXCL);
  }
}

// Reserve the new file with a hard link: neither publication nor restoration
// can overwrite a concurrent writer. A displaced original remains recoverable
// when its name has already been taken by another process.
function appendRegistration(
  project: string,
  registration: ReturnType<typeof projectConfiguration>,
  entry: ProjectSkill,
  guard: () => void,
) {
  const { config, skills } = registration;
  const { text, path } = config;
  const existing = config.value.skillSources !== undefined;
  const candidate = applyEdits(
    text,
    modify(
      text,
      existing ? ['skillSources', skills.length] : ['skillSources'],
      existing ? entry : [entry],
      {
        formattingOptions: {
          insertSpaces: true,
          tabSize: 2,
          eol: text.includes('\r\n') ? '\r\n' : '\n',
        },
      },
    ),
  );
  if (Buffer.byteLength(candidate) > 1048576) throw Error('configuration_limit');
  guard();
  const temp = mkdtempSync(join(project, '.skill-registration-'));
  const before = join(temp, 'original.jsonc'),
    next = join(temp, 'candidate.jsonc');
  let moved = false,
    published = false;
  try {
    writeFileSync(next, candidate, { flag: 'wx', mode: config.mode });
    guard();
    if (readConfig(path).etag !== config.etag) throw Error('configuration_conflict');
    if (config.etag !== 'absent') {
      renameSync(path, before);
      moved = true;
      if (readConfig(before).etag !== config.etag) throw Error('configuration_conflict');
    }
    guard();
    reserveConfig(next, path);
    published = true;
    unlinkSync(next);
    if (readConfig(path).text !== candidate) throw Error('configuration_publication_uncertain');
    if (moved) {
      if (readConfig(before).etag !== config.etag)
        throw Error('configuration_publication_uncertain');
      unlinkSync(before);
    }
  } catch (error) {
    if (published)
      throw Object.assign(
        Error('configuration_publication_uncertain'),
        moved ? { backup: before } : {},
      );
    if (moved) {
      try {
        guard();
        reserveConfig(before, path);
        unlinkSync(before);
      } catch {
        throw Object.assign(Error('configuration_backup_retained'), { backup: before });
      }
    }
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw Error('configuration_conflict');
    throw error;
  } finally {
    if (!published) {
      try {
        unlinkSync(next);
      } catch {}
    }
    try {
      rmdirSync(temp);
    } catch {
      /* Never remove a retained backup or third-party entry. */
    }
  }
}

function projectConfiguration(project: string) {
  if (!isAbsolute(project)) throw Error('invalid_project');
  const path = join(project, '.kite-code', 'kite-code.jsonc');
  const parent = lstatSync(dirname(path), { throwIfNoEntry: false });
  if (parent && !parent.isDirectory()) throw Error('unsafe_config');
  const initial = readConfig(path);
  const errors: ParseError[] = [];
  const value = parse(initial.text, errors, { allowTrailingComma: true }) as Record<
    string,
    unknown
  >;
  if (errors.length || !value || Array.isArray(value) || typeof value !== 'object')
    throw Error('invalid_project_configuration');
  const objects: Set<string>[] = [];
  visit(
    initial.text,
    {
      onObjectBegin() {
        objects.push(new Set());
      },
      onObjectProperty(key) {
        const current = objects.at(-1)!;
        if (current.has(key)) throw Error('duplicate_configuration_key');
        current.add(key);
      },
      onObjectEnd() {
        objects.pop();
      },
    },
    { allowTrailingComma: true },
  );
  const config = { path, ...initial, value };
  const entries = config.value.skillSources === undefined ? [] : config.value.skillSources;
  if (!Array.isArray(entries)) throw Error('invalid_project_skills');
  const skills = entries.map((entry): ProjectSkill => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      typeof entry.id !== 'string' ||
      !entry.id ||
      typeof entry.path !== 'string' ||
      !entry.path ||
      (entry.enabled !== undefined && typeof entry.enabled !== 'boolean')
    )
      throw Error('invalid_project_skill');
    return {
      id: entry.id,
      path: entry.path,
      ...(entry.enabled === undefined ? {} : { enabled: entry.enabled }),
    };
  });
  return { config, skills };
}

export async function readProjectSkills(project: string): Promise<ProjectSkill[]> {
  await checkDirectory(project);
  return projectConfiguration(project).skills;
}

function assertIdentity(directory: Directory) {
  const current = lstatSync(directory.path, { bigint: true });
  if (
    !current.isDirectory() ||
    current.isSymbolicLink() ||
    current.ino !== directory.stat.ino ||
    current.dev !== directory.stat.dev
  )
    throw Error('directory_changed');
}

async function matches(target: Directory, files: readonly SnapshotFile[]) {
  const expected = new Map(files.map((file) => [file.path, Buffer.from(file.contents)]));
  async function check(path: string, prefix: string): Promise<boolean> {
    for (const item of await readdir(path, { withFileTypes: true })) {
      const key = prefix + item.name;
      const next = join(path, item.name);
      if (item.isSymbolicLink()) return false;
      if (item.isDirectory()) {
        if (
          ![...expected.keys()].some((name) => name.startsWith(`${key}/`)) ||
          !(await check(next, `${key}/`))
        )
          return false;
      } else {
        const bytes = expected.get(key);
        if (!bytes || !item.isFile()) return false;
        const stat = await lstat(next, { bigint: true });
        if (
          !stat.isFile() ||
          stat.nlink !== 1n ||
          stat.size !== BigInt(bytes.length) ||
          !bytes.equals(await readFile(next))
        )
          return false;
        expected.delete(key);
      }
    }
    return true;
  }
  await checkDirectory(target.path, target.stat);
  const same = (await check(target.path, '')) && expected.size === 0;
  await checkDirectory(target.path, target.stat);
  return same;
}

// Move only a verified publication into a fresh private directory. Never recursively
// remove the live path, which may have been replaced since the registration attempt.
async function withdraw(
  root: Awaited<ReturnType<typeof userDirectories>>,
  target: Directory,
  files: SnapshotFile[],
) {
  await checkRoot(root);
  if (!(await matches(target, files))) throw Error('skill_rollback_ownership_uncertain');
  const recovery = await checkDirectory(await mkdtemp(join(root.skills.path, '.rollback-')));
  const copy = join(recovery.path, 'copy');
  await checkRoot(root);
  await checkDirectory(recovery.path, recovery.stat);
  await checkDirectory(target.path, target.stat);
  moveOwnedDirectory(target.path, copy, target.stat);
  const held = await checkDirectory(copy, target.stat);
  if (!(await matches(held, files))) throw Error('skill_rollback_ownership_uncertain');
  await removeOwnedDirectory(root, recovery);
}

export async function publishSkill(input: {
  root: string;
  project?: string;
  name: string;
  files: readonly { path: string; bytes: Uint8Array }[];
}): Promise<InstallResult | { status: 'conflict'; name: string; reason: string }> {
  const { name, project } = input;
  if (
    !isAbsolute(input.root) ||
    !validSkillSlug(name) ||
    !input.files.length ||
    input.files.length > fileLimit
  )
    throw Error('invalid_skill_snapshot');
  const paths = new Map<string, { spelling: string; file: boolean }>();
  let total = 0;
  const files = input.files.map(({ path, bytes }) => {
    total += bytes.byteLength;
    if (total > snapshotBytes || !registerSkillSnapshotPath(paths, path, true))
      throw Error('invalid_skill_snapshot');
    return { path, contents: Buffer.from(bytes) };
  });
  const document = files.find((file) => file.path === documentName);
  if (!document || document.contents.length > documentBytes) throw Error('invalid_skill_snapshot');
  portableSkillDescription(name, document.contents);
  const conflict = (reason: string) => ({ status: 'conflict' as const, name, reason });
  const workspace = project === undefined ? undefined : await checkDirectory(project);
  const configRoot = workspace
    ? await ensureDirectory(join(workspace.path, '.kite-code'))
    : undefined;
  const registration = workspace ? projectConfiguration(workspace.path) : undefined;
  const destination = join(input.root, name);
  let append = false;
  if (workspace && registration) {
    if (relative(join(workspace.path, '.agents', 'skills'), input.root) !== '')
      throw Error('invalid_project_skill_root');
    const aliases = registration.skills.filter((skill) => {
      const path = resolve(workspace.path, skill.path);
      return (
        skill.id === name ||
        relative(destination, path) === '' ||
        relative(join(destination, documentName), path) === ''
      );
    });
    if (
      aliases.length > 1 ||
      aliases.some(
        (skill) =>
          skill.id !== name ||
          skill.enabled === false ||
          (relative(destination, resolve(workspace.path, skill.path)) !== '' &&
            relative(join(destination, documentName), resolve(workspace.path, skill.path)) !== ''),
      )
    )
      return conflict('project_registration_conflict');
    append = aliases.length === 0;
  }
  const root = await userDirectories(input.root);
  const commit = async (target: Directory) => {
    if (!(await matches(target, files))) throw Error('skill_content_conflict');
    if (!workspace || !registration) return;
    const { config } = registration;
    if (!append) {
      if (projectConfiguration(workspace.path).config.etag !== config.etag)
        throw Error('configuration_conflict');
      return;
    }
    const entry = { id: name, path: `.agents/skills/${name}` };
    appendRegistration(workspace.path, registration, entry, () => {
      if (configRoot) assertIdentity(configRoot);
      for (const directory of [workspace, root.parent, root.skills, target])
        assertIdentity(directory);
    });
  };
  try {
    const result = await publishSnapshot(
      root,
      name,
      files,
      undefined,
      undefined,
      async (target) => {
        try {
          await commit(target);
        } catch (error) {
          if (
            (error as { code?: string }).code !== 'configuration_publication_uncertain' &&
            (error as Error).message !== 'configuration_publication_uncertain'
          )
            try {
              await withdraw(root, target, files);
            } catch (rollback) {
              throw Object.assign(Error('skill_rollback_ownership_uncertain'), {
                cause: rollback,
                destination: target.path,
                backup: (error as { backup?: string }).backup,
              });
            }
          throw error;
        }
      },
    );
    if (result.status === 'already-installed') {
      await commit(await checkDirectory(destination));
      if (append) return { status: 'installed', name };
    }
    return result;
  } catch (error) {
    const code = (error as { code?: string }).code ?? (error as Error).message;
    if (
      [
        'skill_marketplace_target_occupied',
        'skill_content_conflict',
        'configuration_conflict',
        'configuration_busy',
      ].includes(code)
    )
      return conflict(code);
    throw error;
  }
}
