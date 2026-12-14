import creator from '../../assets/skills/skill-creator/SKILL.md' with { type: 'text' };
import installer from '../../assets/skills/skill-installer/SKILL.md' with { type: 'text' };
import { builtinComputerUseSkillId, createBuiltinComputerUseSkillSource } from './builtin';
import { createBuiltinMarkdownSkill } from './builtin-markdown';
import { createPackagedOfficeSkillSources } from './office-source';
/** Packaged immutable knowledge. This registry grants no runtime or filesystem authority. */
export function createBuiltinSkillSources(browserProfile?: 'script') {
  return [
    { id: builtinComputerUseSkillId, source: createBuiltinComputerUseSkillSource(browserProfile) },
    createBuiltinMarkdownSkill(
      'skill-creator',
      'Create, revise, or evaluate a reusable agent skill from a workflow, examples, or feedback.',
      creator,
    ),
    createBuiltinMarkdownSkill(
      'skill-installer',
      'Find and recommend skills from the official Codex and Claude Code GitHub repositories or skills.sh. Install verified skills in Kite when the user explicitly requests installation.',
      installer,
    ),
    ...createPackagedOfficeSkillSources(),
  ];
}
