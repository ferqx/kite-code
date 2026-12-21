import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { createBuiltinSkillSources, officeSkillNotices, SkillError } from '@kite-ai/agent/skills';
import { Database } from '@kite-ai/agent/sqlite-database';
import { initializeDefaultSqliteEngine } from '@kite-ai/agent/sqlite-engine';

type Files = ReadonlyMap<string, string>;
type Entry = { name: string; version: string; files: Files };

function checkDirectory(path: string) {
  if (!lstatSync(path).isDirectory() || relative(realpathSync.native(path), path) !== '')
    throw new SkillError('skill_path_denied');
}

function ensureDirectory(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  checkDirectory(path);
}

// Verify the exact file set. Unexpected helpers could otherwise affect a script's imports.
function verify(root: string, files: Files, requested?: string, ignoreBuild = false) {
  let content: string | undefined;
  checkDirectory(root);
  const children = new Map<string, Set<string>>();
  for (const path of files.keys()) {
    let parent = root;
    for (const component of path.split('/')) {
      if (!component || component === '.' || component === '..' || /[\\:]/u.test(component))
        throw new SkillError('skill_path_denied');
      if (!children.has(parent)) children.set(parent, new Set());
      children.get(parent)!.add(component);
      parent = join(parent, component);
    }
  }
  for (const [directory, names] of children) {
    checkDirectory(directory);
    const actual = readdirSync(directory, { withFileTypes: true })
      .filter((entry) => {
        if (!ignoreBuild || directory !== root || entry.name !== '.installed-build') return true;
        return !entry.isFile();
      })
      .map((entry) => entry.name);
    if (actual.length !== names.size || actual.some((name) => !names.has(name)))
      throw new SkillError('skill_version_changed');
  }
  for (const [path, expected] of files) {
    const target = join(root, path);
    const stat = lstatSync(target);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== Buffer.byteLength(expected))
      throw new SkillError('skill_version_changed');
    const bytes = readFileSync(target);
    if (!bytes.equals(Buffer.from(expected))) throw new SkillError('skill_version_changed');
    if (path === requested) content = bytes.toString('utf8');
  }
  return content;
}

function cleanup(work: string) {
  try {
    checkDirectory(work);
    rmSync(work, { recursive: true, force: true, maxRetries: 2 });
  } catch (error) {
    process.emitWarning('System skill cleanup deferred', {
      code: (error as NodeJS.ErrnoException).code ?? 'skill_cleanup_failed',
    });
  }
}

function publish(root: string, files: Files, state: string) {
  const work = mkdtempSync(join(state, 'work-'));
  const stage = join(work, 'next');
  const previous = join(work, 'previous');
  let preserveBackup = false;
  try {
    for (const [path, text] of files) {
      const target = join(stage, path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, text, { flag: 'wx', mode: 0o600 });
    }
    verify(stage, files);
    if (lstatSync(root, { throwIfNoEntry: false })) {
      checkDirectory(root);
      renameSync(root, previous);
    }
    try {
      renameSync(stage, root);
    } catch (error) {
      if (lstatSync(previous, { throwIfNoEntry: false })) {
        preserveBackup = true;
        renameSync(previous, root);
        preserveBackup = false;
      }
      throw error;
    }
  } finally {
    if (!preserveBackup) cleanup(work);
  }
}

// An empty SQLite file supplies a process-scoped writer lock, including crash release.
// Do not write a table or journal on ordinary startup.
function synchronize(userRoot: string, root: string, files: Files, development: boolean) {
  const state = join(userRoot, '.system-skill-sync');
  ensureDirectory(state);
  const path = join(state, 'lock.sqlite');
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new SkillError('skill_path_denied');
  initializeDefaultSqliteEngine();
  const db = new Database(path, { create: true });
  try {
    db.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE');
    const pending = readdirSync(state).filter((name) => /^work-[a-zA-Z0-9]{6}$/.test(name));
    try {
      verify(root, files, undefined, development);
    } catch {
      publish(root, files, state);
    }
    // Only discard abandoned backups once a complete live tree is available.
    for (const name of pending) cleanup(join(state, name));
  } finally {
    db.close();
  }
}

type SystemResource = Readonly<{ id: string; version: string; path: string }>;

export type SystemSkills = {
  installerScript?: { path: string; read(): string | undefined };
  resource(absolutePath: string): SystemResource | undefined;
  directory(id: string, version: string): string;
  verify(id: string, version: string, requested?: string): string | undefined;
};

/** Startup only. Inventory is from the packaged registry, never from user directories. */
export async function initializeSystemSkills(
  userRoot: string,
  buildId?: string,
): Promise<SystemSkills> {
  const registry = createBuiltinSkillSources();
  const entries = new Map<string, Entry>();
  const declared: SystemResource[] = [];
  const files = await officeSkillNotices();
  try {
    for (const { id, source } of registry) {
      const summary = (await source.list()).entries[0]!;
      const input = {
        id: summary.id,
        version: summary.version,
        availableCapabilities: summary.requiredCapabilities,
      };
      const skill = await source.load(input);
      const contents = new Map([['SKILL.md', skill.body]]);
      for (const { path } of skill.resources) {
        const resource = await source.readResource({ ...input, skillId: summary.id, path });
        contents.set(path, resource.body);
        declared.push({ id, version: summary.version, path });
      }
      if (!/^[a-z0-9-]+$/.test(summary.name)) throw new SkillError('skill_path_denied');
      for (const [path, body] of contents) {
        if (!path.split('/').every((part) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part)))
          throw new SkillError('skill_path_denied');
        files.set(`${summary.name}/${path}`, body);
      }
      entries.set(id, { name: summary.name, version: summary.version, files: contents });
    }
  } finally {
    await Promise.all(registry.map(({ source }) => source.dispose()));
  }
  ensureDirectory(userRoot);
  const skills = join(userRoot, 'skills');
  ensureDirectory(skills);
  const root = join(skills, '.system');
  // Development builds change on unrelated edits. Compare only the shipped skills
  // and leave an identical installed client's receipt intact.
  const development = !buildId || buildId.startsWith('development-');
  if (!development) files.set('.installed-build', buildId);
  synchronize(userRoot, root, files, development);
  const get = (id: string, version: string) => {
    const entry = entries.get(id);
    if (!entry || entry.version !== version) throw new SkillError('skill_version_changed');
    return entry;
  };
  // Match only the exact native paths published for declared resources.
  // SKILL.md and other releases are not grants.
  const resources = new Map(
    declared.map((target) => [
      join(root, get(target.id, target.version).name, target.path),
      Object.freeze(target),
    ]),
  );
  const installer = entries.get('kite.skill-installer');
  const script = 'scripts/install.py';
  return {
    installerScript: installer?.files.has(script)
      ? {
          path: join(root, installer.name, script),
          read: () => verify(join(root, installer.name), installer.files, script),
        }
      : undefined,
    resource: (path) => resources.get(path),
    directory(id, version) {
      return join(root, get(id, version).name);
    },
    verify(id, version, requested) {
      const entry = get(id, version);
      try {
        return verify(join(root, entry.name), entry.files, requested);
      } catch {
        throw new SkillError('skill_version_changed');
      }
    },
  };
}
