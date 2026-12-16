import desktop from '../../assets/skills/computer-use/SKILL.md' with { type: 'text' };
import creator from '../../assets/skills/skill-creator/SKILL.md' with { type: 'text' };
import installer from '../../assets/skills/skill-installer/SKILL.md' with { type: 'text' };
import { builtinBrowserUseSkillId, createBuiltinBrowserUseSkillSource } from './builtin';
import { createBuiltinMarkdownSkill } from './builtin-markdown';
import { createPackagedOfficeSkillSources } from './office-source';
/** Packaged immutable knowledge. This registry grants no runtime or filesystem authority. */
export function createBuiltinSkillSources(browserProfile?: 'script') {
  return [
    { id: builtinBrowserUseSkillId, source: createBuiltinBrowserUseSkillSource(browserProfile) },
    createBuiltinMarkdownSkill(
      'skill-creator',
      'Author a new skill or edit and evaluate its instructions from examples, workflows or feedback. Use skill-installer for installing or updating from an existing source.',
      creator,
    ),
    createBuiltinMarkdownSkill(
      'skill-installer',
      'Explain what skills can do, explore practical use cases, find, compare and recommend skills for a task or project. Install, update, repair or verify Kite skills from local folders, archives, repositories or marketplaces. Use for source-based upgrades and conflicts. Write only on explicit request.',
      installer,
    ),
    createBuiltinMarkdownSkill(
      'computer-use',
      'Inspect and operate authorized local desktop applications and native dialogs through accessibility controls.',
      desktop,
      ['shell.execute'],
      'computer-use',
    ),
    ...createPackagedOfficeSkillSources(),
  ];
}
