import { createHash } from 'node:crypto';
import { type SkillDocument, SkillError, type SkillSummary } from './index';

/** Source for a packaged skill whose instructions fit in a single Markdown file. */
export function createBuiltinMarkdownSkill(
  name: string,
  description: string,
  body: string,
  requiredCapabilities: string[] = [],
  id = `kite.${name}`,
) {
  const sourceId = `builtin:${id}`;
  const version = createHash('sha256').update(body).digest('hex');
  const summary: SkillSummary = {
    id: sourceId,
    version,
    name,
    description,
    location: `${sourceId}/SKILL.md`,
    requiredCapabilities,
  };
  const document: SkillDocument = { ...summary, body };
  let discovered = false;
  let closed = false;
  const assertOpen = () => {
    if (closed) throw new SkillError('knowledge_source_closed');
  };
  const check = (selected: string, expected?: string) => {
    assertOpen();
    if (!discovered || selected !== sourceId) throw new SkillError('skill_not_discovered');
    if (expected !== undefined && expected !== version)
      throw new SkillError('skill_version_changed');
  };
  return {
    id,
    source: {
      async list() {
        assertOpen();
        discovered = true;
        return { entries: [structuredClone(summary)], errors: [] };
      },
      async load(input: {
        id: string;
        version?: string;
        availableCapabilities?: readonly string[];
      }) {
        check(input.id, input.version);
        if (requiredCapabilities.some((id) => !input.availableCapabilities?.includes(id)))
          throw new SkillError('skill_capability_missing');
        return { ...structuredClone(document), resources: [] };
      },
      async readDocument(input: { id: string; version: string; maxTextBytes: number }) {
        check(input.id, input.version);
        if (!Number.isSafeInteger(input.maxTextBytes) || input.maxTextBytes < 1)
          throw new SkillError('invalid_skill_configuration');
        if (Buffer.byteLength(body) > input.maxTextBytes) throw new SkillError('skill_text_limit');
        return structuredClone(document);
      },
      async readResource(input: { skillId: string; version: string }) {
        check(input.skillId, input.version);
        throw new SkillError('skill_resource_not_declared');
      },
      async dispose() {
        closed = true;
      },
    },
  };
}
