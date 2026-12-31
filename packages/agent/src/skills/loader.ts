import { createHash } from 'node:crypto';
import {
  createKnowledgeReadScope,
  type KnowledgeFileAccess,
  type KnowledgeReadScope,
} from '../platform/knowledge-reads';
import type { SkillBody, SkillSummary } from './index';
import { SkillError } from './skill-error';

export const skillHash = (text: string) => createHash('sha256').update(text).digest('hex');

interface Resources {
  /** Only packaged assets have an inventory for installation. */
  paths?: readonly string[];
  read(path: string): Promise<{ version: string; body: string }>;
}
interface OpenSkill {
  summary: SkillSummary;
  body(): Promise<string> | string;
  resources?(): Promise<Resources> | Resources;
}
interface SkillProvider {
  discover(files: KnowledgeFileAccess): Promise<{
    entries: Map<string, SkillSummary>;
    errors: { location: string; code: string }[];
  }>;
  open(
    entry: SkillSummary,
    files: KnowledgeFileAccess,
    maxTextBytes?: number,
  ): Promise<OpenSkill> | OpenSkill;
}

type Access = { version?: string; availableCapabilities?: readonly string[] };

/** Keep discovery, authorization and resource reads inside one admitted operation per request. */
export function createSkillLoader(provider: SkillProvider, fileScope?: KnowledgeReadScope) {
  const scope = fileScope ?? createKnowledgeReadScope();
  let entries = new Map<string, SkillSummary>();
  let closed = false;
  function run<T>(operation: (files: KnowledgeFileAccess) => Promise<T>) {
    if (closed && !fileScope) return Promise.reject<T>(new SkillError('knowledge_source_closed'));
    return scope.run(operation);
  }
  async function open(
    id: string,
    version: string | undefined,
    files: KnowledgeFileAccess,
    limit?: number,
  ) {
    const entry = entries.get(id);
    if (!entry) throw new SkillError('skill_not_discovered');
    const skill = await provider.open(entry, files, limit);
    if ((version ?? entry.version) !== skill.summary.version)
      throw new SkillError('skill_version_changed');
    return skill;
  }
  function authorize(skill: OpenSkill, input: Access) {
    if (
      skill.summary.requiredCapabilities.some((cap) => !input.availableCapabilities?.includes(cap))
    )
      throw new SkillError('skill_capability_missing');
  }
  const resourceId = (summary: SkillSummary, path: string) =>
    skillHash(`${summary.id}:${summary.version}:${path}`);
  return {
    list() {
      return run(async (files) => {
        const next = await provider.discover(files);
        entries = next.entries;
        return {
          entries: structuredClone([...entries.values()].sort((a, b) => a.id.localeCompare(b.id))),
          errors: next.errors,
        };
      });
    },
    load(input: Access & { id: string }): Promise<SkillBody> {
      return run(async (files) => {
        const skill = await open(input.id, input.version, files);
        authorize(skill, input);
        const body = await skill.body();
        const paths = (await skill.resources?.())?.paths ?? [];
        return {
          ...structuredClone(skill.summary),
          body,
          resources: paths.map((path) => ({ id: resourceId(skill.summary, path), path })),
        };
      });
    },
    /** Human preview never supplies resources or execution authority. */
    readDocument(input: { id: string; version: string; maxTextBytes: number }) {
      return run(async (files) => {
        const limit = input.maxTextBytes;
        if (!Number.isSafeInteger(limit) || limit < 1)
          throw new SkillError('invalid_skill_configuration');
        if (typeof input.version !== 'string') throw new SkillError('skill_version_changed');
        const skill = await open(input.id, input.version, files, limit);
        const body = await skill.body();
        if (Buffer.byteLength(body) > limit) throw new SkillError('skill_text_limit');
        return { ...structuredClone(skill.summary), body };
      });
    },
    readResource(input: Access & { skillId: string; version: string; path: string }) {
      return run(async (files) => {
        const skill = await open(input.skillId, input.version, files);
        if (!skill.resources) throw new SkillError('skill_resource_not_declared');
        authorize(skill, input);
        const resources = await skill.resources();
        const path = input.path;
        if (resources.paths && !resources.paths.includes(path))
          throw new SkillError('skill_resource_not_declared');
        return { id: resourceId(skill.summary, path), ...(await resources.read(path)) };
      });
    },
    dispose() {
      closed = true;
      return scope.dispose();
    },
  };
}
