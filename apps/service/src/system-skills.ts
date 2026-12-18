import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {
  createBuiltinSkillSources,
  type InstallerResource,
  installerSkillMarkdown,
  installerSkillScripts,
  officeSkillNotices,
  SkillError,
} from '@kite-ai/agent/skills';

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
function verify(root: string, files: Files, requested?: string) {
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
    const actual = readdirSync(directory);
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

function matches(root: string, files: Files) {
  try {
    verify(root, files);
    return true;
  } catch {
    return false;
  }
}

// A release is published by one same-volume rename. Never overwrite a user's
// changes or an older client's active paths. Concurrent initializers converge.
function publish(root: string, files: Files) {
  const digest = createHash('sha256')
    .update(JSON.stringify([...files]))
    .digest('hex');
  const existing = readdirSync(root).filter(
    (name) =>
      name === digest ||
      (name.startsWith(`${digest}-`) && /^\d+$/.test(name.slice(digest.length + 1))),
  );
  for (const name of existing.sort()) {
    const path = join(root, name);
    if (matches(path, files)) return path;
  }
  const stage = mkdtempSync(join(root, '.pending-'));
  const created: string[] = [];
  const directories = new Set<string>();
  try {
    for (const [path, text] of files) {
      const target = join(stage, path);
      let dir = dirname(target);
      while (dir !== stage) {
        directories.add(dir);
        dir = dirname(dir);
      }
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, text, { flag: 'wx', mode: 0o600 });
      created.push(target);
    }
    verify(stage, files);
    for (let n = 0; n <= existing.length + 1; n++) {
      const target = join(root, n ? `${digest}-${n}` : digest);
      if (!lstatSync(target, { throwIfNoEntry: false })) {
        try {
          renameSync(stage, target);
          return target;
        } catch (error) {
          if (!lstatSync(target, { throwIfNoEntry: false })) throw error;
        }
      }
      if (matches(target, files)) return target;
    }
    throw new SkillError('skill_unavailable');
  } finally {
    if (lstatSync(stage, { throwIfNoEntry: false })) {
      checkDirectory(stage);
      for (const path of created) {
        checkDirectory(dirname(path));
        unlinkSync(path);
      }
      for (const dir of [...directories].sort((a, b) => b.length - a.length)) rmdirSync(dir);
      rmdirSync(stage);
    }
  }
}

type SystemResource = Readonly<{ id: string; version: string; path: string }>;

export type SystemSkills = {
  resource(absolutePath: string): SystemResource | undefined;
  directory(id: string, version: string): string;
  verify(id: string, version: string, requested?: string): string | undefined;
};

/** Startup only. Inventory is from the packaged registry, never from user directories. */
export async function initializeSystemSkills(
  userRoot: string,
  installer?: InstallerResource,
): Promise<SystemSkills> {
  const registry = createBuiltinSkillSources(installer);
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
      const contents = new Map([
        ['SKILL.md', id === 'kite.skill-installer' ? installerSkillMarkdown : skill.body],
      ]);
      if (id === 'kite.skill-installer') {
        for (const [path, body] of await installerSkillScripts()) contents.set(path, body);
      }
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
  ensureDirectory(root);
  const generation = publish(root, files);
  const get = (id: string, version: string) => {
    const entry = entries.get(id);
    if (!entry || entry.version !== version) throw new SkillError('skill_version_changed');
    return entry;
  };
  // Match only the exact native paths published for declared resources.
  // SKILL.md, installer implementation files and other releases are not grants.
  const resources = new Map(
    declared.map((target) => [
      join(generation, get(target.id, target.version).name, target.path),
      Object.freeze(target),
    ]),
  );
  return {
    resource: (path) => resources.get(path),
    directory(id, version) {
      return join(generation, get(id, version).name);
    },
    verify(id, version, requested) {
      const entry = get(id, version);
      try {
        return verify(join(generation, entry.name), entry.files, requested);
      } catch {
        throw new SkillError('skill_version_changed');
      }
    },
  };
}
