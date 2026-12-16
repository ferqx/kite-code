import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseDocument } from 'yaml';
import {
  createKnowledgeReadScope,
  type KnowledgeFileAccess,
  KnowledgeReadCleanupError,
  type KnowledgeReadScope,
} from '../platform/knowledge-reads';

export { registerSkillReadTool } from '../execution/definition-owner';
export {
  type KnowledgeFileAccess,
  KnowledgeReadCleanupError,
  type KnowledgeReadScope,
} from '../platform/knowledge-reads';

export interface SkillSummary {
  id: string;
  version: string;
  name: string;
  description: string;
  location: string;
  requiredCapabilities: string[];
}
export interface SkillDocument extends SkillSummary {
  body: string;
}
export interface SkillBody extends SkillDocument {
  resources: { id: string; path: string }[];
  sharedResourcePaths?: string[];
  fileReadBody?: string;
}
export interface SkillSourceOptions {
  knowledgeScope?: KnowledgeReadScope;
  trustedRoots: readonly string[];
  /** Explicit SKILL.md files or Skill directories; no home/workspace auto-discovery. */
  locations: readonly string[];
  /** Trusted host identity for a single sealed knowledge document, independent of its mount. */
  sealedIdentity?: string;
  /** Exact installed package supplying parent-relative references for this one Skill. */
  sharedResources?: {
    root: string;
    manifest(files: KnowledgeFileAccess): Promise<ReadonlyMap<string, string>>;
  };
  limits?: { maxSkills?: number; maxTextBytes?: number; maxResources?: number };
}
export class SkillError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function inside(root: string, path: string) {
  const part = relative(root, path);
  return part === '' || (part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part));
}

function skillDescription(front: string): string {
  try {
    // Read only a direct scalar. Converting the document to JS could expand aliases.
    const value = parseDocument(front, { logLevel: 'silent', prettyErrors: false }).get(
      'description',
    );
    return typeof value === 'string' ? value.trim().slice(0, 4096) : '';
  } catch {
    return '';
  }
}

/** Knowledge only: import/factory performs no I/O and never executes referenced code. */
export function createSkillSource(options: SkillSourceOptions) {
  const roots = [...options.trustedRoots];
  const locations = [...options.locations];
  const maximum = options.limits?.maxSkills;
  const textBytes = options.limits?.maxTextBytes;
  const resourceMaximum = options.limits?.maxResources;
  const shared = options.sharedResources;
  if (
    !roots.length ||
    roots.some((root) => !isAbsolute(root) || root.length > 4096) ||
    (maximum !== undefined && locations.length > maximum) ||
    locations.some((path) => !isAbsolute(path) || path.length > 4096) ||
    (shared !== undefined &&
      (locations.length !== 1 ||
        !isAbsolute(shared.root) ||
        !inside(shared.root, locations[0]!))) ||
    (options.sealedIdentity !== undefined &&
      (locations.length !== 1 ||
        options.sealedIdentity.length !== 70 ||
        !/^skill-[a-f0-9]{64}$/.test(options.sealedIdentity))) ||
    [maximum, textBytes, resourceMaximum].some(
      (value) => value !== undefined && (!Number.isSafeInteger(value) || value < 1),
    )
  )
    throw new SkillError('invalid_skill_configuration');
  const scope = options.knowledgeScope ?? createKnowledgeReadScope();
  let entries = new Map<string, SkillSummary>();
  async function read(
    path: string,
    files: KnowledgeFileAccess,
    maximumBytes = textBytes,
    verification?: { root: string; digest: string },
  ) {
    const target = await realpath(path);
    const trusted = await Promise.all(
      (verification ? [verification.root] : roots).map((root) => realpath(root)),
    );
    if (verification && (relative(path, target) || relative(verification.root, trusted[0]!)))
      throw new SkillError('skill_resource_denied');
    if (!trusted.some((root) => inside(root, target))) throw new SkillError('skill_path_denied');
    const expected = await lstat(target);
    if (verification && (!expected.isFile() || expected.nlink !== 1))
      throw new SkillError('skill_resource_denied');
    const flags =
      constants.O_RDONLY | constants.O_NOFOLLOW | (verification ? constants.O_NONBLOCK : 0);
    return files.read(target, flags, async (handle) => {
      const stat = await handle.stat();
      if (verification && (!stat.isFile() || stat.nlink !== 1))
        throw new SkillError('skill_resource_denied');
      if (stat.dev !== expected.dev || stat.ino !== expected.ino)
        throw new SkillError('skill_path_changed');
      if (!stat.isFile() || (maximumBytes !== undefined && stat.size > maximumBytes))
        throw new SkillError('skill_text_limit');
      // Verify the path after opening; never follow a newly replaced target outside the root.
      if ((await realpath(path)) !== target) throw new SkillError('skill_path_changed');
      // One extra byte detects growth after stat. No implicit content quota: the
      // host may opt into a limit, and allocation/read failures remain local.
      const bytes = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const chunk = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!chunk.bytesRead) break;
        offset += chunk.bytesRead;
      }
      if ((maximumBytes !== undefined && offset > maximumBytes) || offset > stat.size)
        throw new SkillError('skill_text_limit');
      const content = bytes.subarray(0, offset);
      if (
        verification &&
        createHash('sha256').update(content).digest('hex') !== verification.digest
      )
        throw new SkillError('skill_resource_changed');
      let body: string;
      try {
        body = new TextDecoder('utf-8', { fatal: true }).decode(content);
      } catch {
        throw new SkillError('skill_text_invalid');
      }
      if (body.includes('\0')) throw new SkillError('skill_text_invalid');
      return { target, body };
    });
  }
  const hasParent = (path: string) => path.split(/[\\/]/).includes('..');
  const isLocalResourcePath = (path: string) =>
    !isAbsolute(path) && path.length <= 4096 && !hasParent(path);
  function sharedTarget(location: string, path: string) {
    const reference = /^((?:\.\.\/)+)([^\p{Cc}\s\\<>:"|?*#%]+)$/u.exec(path);
    if (!shared || !reference || path.length > 4096) return;
    const [, parents, filename] = reference;
    const parts = filename!.split('/');
    if (parts.some((part) => !part || part.startsWith('.') || part.endsWith('.'))) return;
    const directory = resolve(location, '..');
    const prefix = relative(shared.root, directory);
    if (
      !inside(shared.root, directory) ||
      !prefix ||
      parents!.length / 3 > prefix.split(sep).length
    )
      return;
    const target = resolve(directory, path);
    const key = relative(shared.root, target).split(sep).join('/');
    if (key.split('/').some((part) => part.startsWith('.'))) return;
    return { target, key };
  }
  function summary(target: string, body: string): SkillSummary {
    const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)?.[1] ?? '';
    const field = (key: string) =>
      new RegExp(`^${key}:\\s*(.*)$`, 'm')
        .exec(front)?.[1]
        ?.trim()
        .replace(/^['"]|['"]$/g, '');
    const name = field('name') ?? relative(resolve(target, '..', '..'), resolve(target, '..'));
    const description = skillDescription(front);
    const requires = field('required-capabilities') ?? '';
    const requiredCapabilities = requires
      .replace(/^\[|\]$/g, '')
      .split(',')
      .map((value) => value.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
    if (
      name.length > 256 ||
      requiredCapabilities.length > 64 ||
      requiredCapabilities.some((value) => value.length > 256)
    )
      throw new SkillError('skill_metadata_limit');
    return {
      id: options.sealedIdentity ?? `skill-${hash(target)}`,
      version: hash(body),
      name,
      description,
      location: target,
      requiredCapabilities,
    };
  }
  async function readDocument(
    input: { id: string; version: string; maxTextBytes: number },
    files: KnowledgeFileAccess,
  ): Promise<SkillDocument> {
    if (!Number.isSafeInteger(input.maxTextBytes) || input.maxTextBytes < 1)
      throw new SkillError('invalid_skill_configuration');
    const entry = entries.get(input.id);
    if (!entry) throw new SkillError('skill_not_discovered');
    const value = await read(
      entry.location,
      files,
      Math.min(input.maxTextBytes, textBytes ?? input.maxTextBytes),
    );
    const current = summary(value.target, value.body);
    if (input.version !== current.version) throw new SkillError('skill_version_changed');
    return { ...current, body: value.body };
  }
  async function load(
    input: {
      id: string;
      version?: string;
      availableCapabilities?: readonly string[];
    },
    files: KnowledgeFileAccess,
  ) {
    const entry = entries.get(input.id);
    if (!entry) throw new SkillError('skill_not_discovered');
    const value = await read(entry.location, files);
    const current = summary(value.target, value.body);
    if ((input.version ?? entry.version) !== current.version)
      throw new SkillError('skill_version_changed');
    const missing = current.requiredCapabilities.filter(
      (capability) => !input.availableCapabilities?.includes(capability),
    );
    if (missing.length) throw new SkillError('skill_capability_missing');
    const resources: SkillBody['resources'] = [];
    const sharedReferences = new Map<string, ReturnType<typeof sharedTarget>>();
    const add = (path: string) => {
      if (resources.some((item) => item.path === path)) return;
      if (resourceMaximum !== undefined && resources.length >= resourceMaximum)
        throw new SkillError('skill_resource_limit');
      resources.push({ id: hash(`${current.id}:${current.version}:${path}`), path });
    };
    for (const match of value.body.matchAll(/\[[^\]]*\]\(([^\s)]+)\)/g)) {
      const path = match[1]!;
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path) || path.startsWith('#')) continue;
      if (shared && hasParent(path)) {
        sharedReferences.set(path, sharedTarget(current.location, path));
        continue;
      }
      if (isLocalResourcePath(path)) add(path);
    }
    if (shared) {
      // Imported Skills also use inline code spans for literal Markdown file references.
      for (const match of value.body.matchAll(/(?<!`)`((?:\.\.\/)+[^`\s]+\.md)`(?!`)/gi)) {
        const path = match[1]!;
        sharedReferences.set(path, sharedTarget(current.location, path));
      }
    }
    let manifest: ReadonlyMap<string, string> | undefined;
    if (shared && [...sharedReferences.values()].some(Boolean)) {
      try {
        manifest = await shared.manifest(files);
      } catch (error) {
        if (!(error instanceof SkillError) || error.code !== 'skill_resource_snapshot_unavailable')
          throw error;
      }
    }
    const sharedResourcePaths: string[] = [];
    for (const [path, reference] of sharedReferences) {
      if (!reference || !manifest?.has(reference.key)) continue;
      add(path);
      sharedResourcePaths.push(path);
    }
    const skill: SkillBody = {
      ...current,
      body: value.body,
      resources,
      ...(sharedResourcePaths.length ? { sharedResourcePaths } : {}),
    };
    return { skill, sharedReferences, manifest };
  }
  return {
    list() {
      return scope.run(async (files) => {
        const next = new Map<string, SkillSummary>();
        const errors: { location: string; code: string }[] = [];
        for (const location of locations) {
          try {
            const value = await read(
              location.endsWith('SKILL.md') ? location : join(location, 'SKILL.md'),
              files,
            );
            const entry = summary(value.target, value.body);
            if (next.has(entry.id)) throw new SkillError('duplicate_skill_location');
            next.set(entry.id, entry);
          } catch (error) {
            if (error instanceof KnowledgeReadCleanupError) throw error;
            errors.push({
              location,
              code: error instanceof SkillError ? error.code : 'skill_unavailable',
            });
          }
        }
        entries = next;
        return { entries: [...next.values()].sort((a, b) => a.id.localeCompare(b.id)), errors };
      });
    },
    load: (input: Parameters<typeof load>[0]) =>
      scope.run(async (files) => (await load(input, files)).skill),
    /** Human-facing knowledge preview only; never supplies resources or execution authority. */
    readDocument: (input: { id: string; version: string; maxTextBytes: number }) =>
      scope.run((files) => readDocument(input, files)),
    async readResource(input: {
      skillId: string;
      version: string;
      path: string;
      availableCapabilities?: readonly string[];
    }) {
      return scope.run(async (files) => {
        const { skill, sharedReferences, manifest } = await load(
          {
            id: input.skillId,
            version: input.version,
            availableCapabilities: input.availableCapabilities,
          },
          files,
        );
        let value: Awaited<ReturnType<typeof read>>;
        if (shared && hasParent(input.path)) {
          const target = sharedTarget(skill.location, input.path);
          if (!target) throw new SkillError('skill_resource_denied');
          if (!sharedReferences.has(input.path))
            throw new SkillError('skill_resource_not_declared');
          if (!manifest) throw new SkillError('skill_resource_snapshot_unavailable');
          const expected = manifest.get(target.key);
          if (!expected) throw new SkillError('skill_resource_missing');
          try {
            value = await read(target.target, files, textBytes, {
              root: shared.root,
              digest: expected,
            });
          } catch (cause) {
            if (['ENOENT', 'ENOTDIR'].includes((cause as { code?: string }).code ?? ''))
              throw new SkillError('skill_resource_missing');
            throw cause;
          }
        } else {
          if (!isLocalResourcePath(input.path)) throw new SkillError('skill_resource_denied');
          if (!skill.resources.some((resource) => resource.path === input.path))
            throw new SkillError('skill_resource_not_declared');
          value = await read(resolve(skill.location, '..', input.path), files);
        }
        return {
          id: hash(`${skill.id}:${skill.version}:${input.path}`),
          version: hash(value.body),
          body: value.body,
        };
      });
    },
    dispose: () => scope.dispose(),
  };
}

export { builtinBrowserUseSkillId, createBuiltinBrowserUseSkillSource } from './builtin';

export { bundledOfficeSkillDirectory } from './office-source';
export { createBuiltinSkillSources, type InstallerResource } from './registry';
