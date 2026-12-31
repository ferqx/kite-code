import scriptApi from '../../assets/skills/browser-use/references/browser-api.md' with {
  type: 'text',
};
import scriptBody from '../../assets/skills/browser-use/SKILL.md' with { type: 'text' };
import { createBuiltinSkillSource } from './builtin-source';
import { skillHash } from './loader';

export const builtinBrowserUseSkillId = 'browser-use';
const version = skillHash(scriptBody + scriptApi);
const apiVersion = skillHash(scriptApi);

export function createBuiltinBrowserUseSkillSource() {
  return createBuiltinSkillSource({
    id: builtinBrowserUseSkillId,
    name: builtinBrowserUseSkillId,
    description:
      'Operate the authorized built-in browser through structured navigation, observations and form actions.',
    version,
    requiredCapabilities: ['browser.execute'],
    readDocument: () => scriptBody,
    resources: [{ path: 'references/browser-api.md', version: apiVersion, read: () => scriptApi }],
  }).source;
}
