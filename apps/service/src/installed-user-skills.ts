import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { AgentError } from '@kite-ai/agent';
import type { Json } from '@kite-ai/agent/extensions';
import {
  builtinBrowserUseSkillId,
  type KnowledgeFileAccess,
  KnowledgeReadCleanupError,
  SkillError,
} from '@kite-ai/agent/skills';

const kitePrefix = 'user-skill.';
const agentsPrefix = 'agents-skill.';
const pluginResourceManifestMaxBytes = 16 * 1024 * 1024;
export const isManagedPluginSkillId = (id: string) => /^plugin-skill-[a-f0-9]{64}$/.test(id);
export type SealedPluginSkill = {
  readonly id: string;
  readonly path: string;
  readonly digest: string;
};
const snapshotPattern =
  /^kite-plugin-skill:v1\/(plugin-[a-f0-9]{64})\/([a-f0-9]{40})\/([a-f0-9]{64})\/skills\/([a-z0-9][a-z0-9-]{0,63})$/;
export function parsePluginSkillSnapshotPath(path: string) {
  const match = snapshotPattern.exec(path);
  if (!match || match[0] !== path) return undefined;
  const [, plugin, revision, content, name] = match;
  return { plugin: plugin!, object: `${revision}-${content}`, name: name! };
}
export function pluginSkillSnapshotPath(
  plugin: string,
  revision: string,
  content: string,
  name: string,
) {
  return `kite-plugin-skill:v1/${plugin}/${revision}/${content}/skills/${name}`;
}
export const pluginSkillSnapshotIdentity = (path: string) =>
  `skill-${createHash('sha256').update(path).digest('hex')}`;
const slug = /^[a-z\d](?:[a-z\d-]{0,62}[a-z\d])?$/;
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/;
const validDirectory = (name: string) =>
  slug.test(name) &&
  !reserved.test(name) &&
  name !== builtinBrowserUseSkillId &&
  name !== 'computer-use';

export interface InstalledUserSkill {
  readonly id: string;
  readonly path: string;
  readonly root: string;
  readonly digest?: string;
  readonly origin?: '.agents';
  readonly plugin?: true;
  readonly pluginSnapshotPath?: string;
  readonly pluginResourceSnapshot?: { root: string; manifestPath: string; content: string };
}

export async function installedPluginResourceManifest(
  snapshot: NonNullable<InstalledUserSkill['pluginResourceSnapshot']>,
  files: KnowledgeFileAccess,
): Promise<ReadonlyMap<string, string>> {
  const { manifestPath, content } = snapshot;
  try {
    const before = await lstat(manifestPath);
    if (
      !before.isFile() ||
      before.nlink !== 1 ||
      before.size > pluginResourceManifestMaxBytes ||
      relative(manifestPath, await realpath(manifestPath))
    )
      throw new SkillError('skill_resource_snapshot_unavailable');
    const manifest = await files.read(
      manifestPath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      async (handle) => {
        const stat = await handle.stat();
        if (
          !stat.isFile() ||
          stat.dev !== before.dev ||
          stat.ino !== before.ino ||
          stat.nlink !== 1 ||
          stat.size !== before.size
        )
          throw new SkillError('skill_resource_snapshot_unavailable');
        // Read only the observed bytes plus one to detect growth without following it.
        const bytes = Buffer.allocUnsafe(stat.size + 1);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        if (offset !== stat.size) throw new SkillError('skill_resource_snapshot_unavailable');
        return JSON.parse(bytes.toString('utf8', 0, offset)) as {
          format?: number;
          content?: string;
          files?: unknown;
        } | null;
      },
    );
    if (
      manifest?.format !== 1 ||
      manifest.content !== content ||
      !Array.isArray(manifest.files) ||
      createHash('sha256').update(JSON.stringify(manifest.files)).digest('hex') !== content
    )
      throw new SkillError('skill_resource_snapshot_unavailable');
    return new Map(manifest.files);
  } catch (cause) {
    if (cause instanceof KnowledgeReadCleanupError) throw cause;
    throw new SkillError('skill_resource_snapshot_unavailable');
  }
}

/** A new child can retain only the exact currently enabled parent version. */
export function inheritEnabledPluginSkills(
  available: readonly InstalledUserSkill[],
  sealed: readonly SealedPluginSkill[],
): InstalledUserSkill[] {
  const captured = new Map(sealed.map((record) => [record.id, record]));
  return available.flatMap((skill) => {
    const record = captured.get(skill.id);
    if (!record || record.digest !== skill.digest) return [];
    if (record.path === skill.pluginSnapshotPath) return [skill];
    if (!isAbsolute(record.path) || record.path !== skill.path) return [];
    // A same-profile legacy child retains the original path-derived knowledge identity.
    const { pluginSnapshotPath: _, pluginResourceSnapshot: _resources, ...legacy } = skill;
    return [legacy];
  });
}

async function ordinaryDirectory(path: string) {
  return (await lstat(path)).isDirectory() && relative(path, await realpath(path)) === '';
}

export async function installedUserSkillDocument(skill: InstalledUserSkill) {
  const document = join(skill.path, 'SKILL.md');
  try {
    if (!(await ordinaryDirectory(skill.root)) || !(await ordinaryDirectory(skill.path)))
      throw new AgentError('skill_path_denied');
    const stat = await lstat(document);
    if (!stat.isFile() || stat.nlink !== 1 || relative(document, await realpath(document)) !== '')
      throw new AgentError('skill_path_denied');
    return document;
  } catch (cause) {
    if (cause instanceof AgentError) throw cause;
    throw new SkillError('skill_unavailable');
  }
}

export async function verifyInstalledUserSkillResource(skill: InstalledUserSkill, path: string) {
  const target = resolve(skill.path, path);
  const within = relative(skill.path, target);
  if (!within || isAbsolute(within) || within === '..' || within.startsWith(`..${sep}`))
    throw new SkillError('skill_resource_denied');
  try {
    const stat = await lstat(target);
    if (!stat.isFile() || stat.nlink !== 1 || relative(target, await realpath(target)) !== '')
      throw new SkillError('skill_resource_denied');
  } catch (cause) {
    if (cause instanceof SkillError) throw cause;
    throw new SkillError('skill_unavailable');
  }
}

/** A custom configuration directory must not cause scans of arbitrary sibling directories. */
export async function discoverInstalledUserSkills(
  userRoot: string,
  agentsRoot?: string,
  inherited?: ReadonlyMap<string, string>,
): Promise<InstalledUserSkill[]> {
  if (inherited?.size === 0) return [];
  const kite = discoverRoot(userRoot, kitePrefix, inherited);
  if (!agentsRoot) return kite;
  const agents = discoverRoot(agentsRoot, agentsPrefix, inherited);
  return (await Promise.all([kite, agents])).flat();
}

async function discoverRoot(
  userRoot: string,
  prefix: typeof kitePrefix | typeof agentsPrefix,
  inherited?: ReadonlyMap<string, string>,
): Promise<InstalledUserSkill[]> {
  let root: string;
  let names: string[];
  try {
    if (!(await lstat(userRoot)).isDirectory()) return [];
    root = join(await realpath(userRoot), 'skills');
    if (!(await ordinaryDirectory(root))) return [];
    names = inherited
      ? [...inherited.keys()]
          .filter((id) => id.startsWith(prefix))
          .map((id) => id.slice(prefix.length))
      : (await readdir(root, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name);
  } catch {
    // An absent or unsafe optional directory has no installed entries.
    return [];
  }
  return names
    .filter(validDirectory)
    .sort()
    .map((name) => {
      const id = `${prefix}${name}`;
      return {
        id,
        path: join(root, name),
        root,
        digest: inherited?.get(id),
        ...(prefix === agentsPrefix ? { origin: '.agents' as const } : {}),
      };
    });
}

/** Decode only the installed rows sealed by Service into the original Run's configuration. */
export function readInstalledUserSkillBindings(configuration: Json | undefined) {
  const bindings = new Map<string, string>();
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration))
    return bindings;
  const skills = configuration.skills;
  if (!Array.isArray(skills)) return bindings;
  for (const row of skills) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const { id, digest, options } = row;
    if (
      !options ||
      typeof options !== 'object' ||
      Array.isArray(options) ||
      (options.installedUserSkill !== true && options.managedPluginSkill !== true)
    )
      continue;
    if (
      Object.keys(options).length !== 1 ||
      typeof id !== 'string' ||
      (options.managedPluginSkill === true
        ? !isManagedPluginSkillId(id)
        : ![kitePrefix, agentsPrefix].some(
            (prefix) => id.startsWith(prefix) && validDirectory(id.slice(prefix.length)),
          )) ||
      typeof digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      bindings.has(id)
    )
      throw new AgentError('child_skill_selection_unavailable');
    bindings.set(id, digest);
  }
  return bindings;
}

/** Only original Runtime selection or recovery configuration reaches this parser. */
export function readSealedPluginSkills(configuration: Json | undefined): SealedPluginSkill[] {
  if (
    !configuration ||
    typeof configuration !== 'object' ||
    Array.isArray(configuration) ||
    !Array.isArray(configuration.skills)
  )
    return [];
  return configuration.skills.flatMap((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return [];
    const { id, path, digest, options } = row;
    if (
      !options ||
      typeof options !== 'object' ||
      Array.isArray(options) ||
      options.managedPluginSkill !== true
    )
      return [];
    if (
      Object.keys(options).length !== 1 ||
      typeof id !== 'string' ||
      !isManagedPluginSkillId(id) ||
      typeof path !== 'string' ||
      !path ||
      path.length > 4096 ||
      (!parsePluginSkillSnapshotPath(path) && !isAbsolute(path)) ||
      typeof digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(digest)
    )
      throw new AgentError('child_skill_selection_unavailable');
    return [{ id, path, digest }];
  });
}
