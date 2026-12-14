import { createHash } from 'node:crypto';
import defaultApi from '../../assets/skills/computer-use/references/browser-api.md' with {
  type: 'text',
};
import defaultBody from '../../assets/skills/computer-use/SKILL.md' with { type: 'text' };
import { scriptApi, scriptBody } from './browser-script';
import { type SkillBody, SkillError, type SkillSummary } from './index';

export const builtinComputerUseSkillId = 'computer-use';
const sourceId = 'builtin:computer-use';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const legacyApiReference =
  'If you need detailed procedures and read_skill_resource is available, read the [Browser API](references/browser-api.md) with read_skill_resource({"skill_id":"computer-use","path":"references/browser-api.md"}).';
const path = 'references/browser-api.md';
function knowledge(body: string, api: string) {
  const summary: SkillSummary = Object.freeze({
    id: sourceId,
    version: hash(body + api),
    name: builtinComputerUseSkillId,
    description:
      'Operate the authorized built-in browser through structured navigation, observations and form actions.',
    location: 'builtin:computer-use/SKILL.md',
    requiredCapabilities: Object.freeze(['browser.execute']) as unknown as string[],
  });
  const resourceId = hash(`${sourceId}:${summary.version}:${path}`);

  return { body, api, summary, resourceId };
}
const ordinary = knowledge(defaultBody, defaultApi);
const scripted = knowledge(scriptBody, scriptApi);

/** Immutable packaged knowledge only. No filesystem roots, execution or capability grants. */
export function createBuiltinComputerUseSkillSource(profile?: 'script') {
  const { body, api, summary, resourceId } = profile === 'script' ? scripted : ordinary;
  let discovered = false;
  let closed = false;
  const open = () => {
    if (closed) throw new SkillError('knowledge_source_closed');
  };
  async function load(input: {
    id: string;
    version?: string;
    availableCapabilities?: readonly string[];
  }): Promise<SkillBody> {
    open();
    if (!discovered || input.id !== sourceId) throw new SkillError('skill_not_discovered');
    if (input.version !== undefined && input.version !== summary.version)
      throw new SkillError('skill_version_changed');
    if (!input.availableCapabilities?.includes('browser.execute'))
      throw new SkillError('skill_capability_missing');
    return {
      ...structuredClone(summary),
      body,
      fileReadBody: body.replace(
        legacyApiReference,
        'When you need detailed procedures, consult the [Browser API](references/browser-api.md).',
      ),
      resources: [{ id: resourceId, path }],
    };
  }
  return {
    async list() {
      open();
      discovered = true;
      return { entries: [structuredClone(summary)], errors: [] };
    },
    load,
    async readDocument(input: { id: string; version: string; maxTextBytes: number }) {
      open();
      if (!discovered || input.id !== sourceId) throw new SkillError('skill_not_discovered');
      if (input.version !== summary.version) throw new SkillError('skill_version_changed');
      if (!Number.isSafeInteger(input.maxTextBytes) || input.maxTextBytes < 1)
        throw new SkillError('invalid_skill_configuration');
      if (Buffer.byteLength(body) > input.maxTextBytes) throw new SkillError('skill_text_limit');
      return { ...structuredClone(summary), body };
    },
    async readResource(input: {
      skillId: string;
      version: string;
      path: string;
      availableCapabilities?: readonly string[];
    }) {
      await load({ ...input, id: input.skillId });
      if (input.path !== path) throw new SkillError('skill_resource_not_declared');
      return { id: resourceId, version: hash(api), body: api };
    },
    async dispose() {
      closed = true;
    },
  };
}
