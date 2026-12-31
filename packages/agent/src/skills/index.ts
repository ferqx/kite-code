import { constants } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  createKnowledgeReadScope,
  type KnowledgeFileAccess,
  KnowledgeReadCleanupError,
  type KnowledgeReadScope,
} from '../platform/knowledge-reads';
import { skillEntry } from './entry';

import { createSkillLoader, skillHash as hash } from './loader';

import { SkillError } from './skill-error';

export { registerSkillReadTool } from '../execution/definition-owner';
export {
  type KnowledgeFileAccess,
  KnowledgeReadCleanupError,
  type KnowledgeReadScope,
} from '../platform/knowledge-reads';
export { skillEntry } from './entry';
export { SkillError } from './skill-error';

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
}
export interface SkillSourceOptions {
  knowledgeScope?: KnowledgeReadScope;
  trustedRoots: readonly string[];
  /** Explicit SKILL.md files or Skill directories; no home/workspace auto-discovery. */
  locations: readonly string[];
  /** Trusted host identity for a single sealed knowledge document, independent of its mount. */
  sealedIdentity?: string;
  limits?: { maxSkills?: number; maxTextBytes?: number };
}
function inside(root: string, path: string) {
  const part = relative(root, path);
  return part === '' || (part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part));
}

/** Knowledge only: import/factory performs no I/O and never executes referenced code. */
export function createSkillSource(options: SkillSourceOptions) {
  const roots = [...options.trustedRoots];
  const locations = [...options.locations];
  const maximum = options.limits?.maxSkills;
  const textBytes = options.limits?.maxTextBytes;
  if (
    !roots.length ||
    roots.some((root) => !isAbsolute(root) || root.length > 4096) ||
    (maximum !== undefined && locations.length > maximum) ||
    locations.some((path) => !isAbsolute(path) || path.length > 4096) ||
    (options.sealedIdentity !== undefined &&
      (locations.length !== 1 ||
        options.sealedIdentity.length !== 70 ||
        !/^skill-[a-f0-9]{64}$/.test(options.sealedIdentity))) ||
    [maximum, textBytes].some(
      (value) => value !== undefined && (!Number.isSafeInteger(value) || value < 1),
    )
  )
    throw new SkillError('invalid_skill_configuration');
  const scope = options.knowledgeScope ?? createKnowledgeReadScope();
  async function read(
    path: string,
    files: KnowledgeFileAccess,
    maximumBytes = textBytes,
    localResource = false,
  ) {
    const target = await realpath(path);
    if (localResource && relative(path, target)) throw new SkillError('skill_resource_denied');
    const trusted = await Promise.all(roots.map((root) => realpath(root)));
    if (!trusted.some((root) => inside(root, target))) throw new SkillError('skill_path_denied');
    const expected = await lstat(target);
    if (localResource && (!expected.isFile() || expected.nlink !== 1))
      throw new SkillError('skill_resource_denied');
    const flags =
      constants.O_RDONLY | constants.O_NOFOLLOW | (localResource ? constants.O_NONBLOCK : 0);
    return files.read(target, flags, async (handle) => {
      const stat = await handle.stat();
      if (localResource && (!stat.isFile() || stat.nlink !== 1))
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
  function summary(target: string, body: string): SkillSummary {
    return {
      id: options.sealedIdentity ?? `skill-${hash(target)}`,
      version: hash(body),
      ...skillEntry(target, body),
      location: target,
    };
  }
  function directoryResources(current: SkillSummary, files: KnowledgeFileAccess) {
    const directory = resolve(current.location, '..');
    return {
      async read(path: string) {
        if (!path || isAbsolute(path) || path.length > 4096 || path.includes('\0'))
          throw new SkillError('skill_resource_denied');
        const target = resolve(directory, path);
        if (hasParent(path) || !inside(directory, target))
          throw new SkillError('skill_resource_denied');
        const value = await read(target, files, textBytes, true);
        return { version: hash(value.body), body: value.body };
      },
    };
  }
  return createSkillLoader(
    {
      async discover(files) {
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
        return { entries: next, errors };
      },
      async open(entry, files, limit) {
        const value = await read(
          entry.location,
          files,
          limit === undefined ? textBytes : Math.min(limit, textBytes ?? limit),
        );
        const current = summary(value.target, value.body);
        return {
          summary: current,
          body: () => value.body,
          resources: () => directoryResources(current, files),
        };
      },
    },
    scope,
  );
}

export { builtinBrowserUseSkillId, createBuiltinBrowserUseSkillSource } from './builtin';

export { bundledOfficeSkillDirectory, officeSkillNotices } from './office-source';
export { createBuiltinSkillSources } from './registry';
