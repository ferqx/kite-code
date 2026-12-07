import creator from '../../assets/skills/skill-creator/SKILL.md' with { type: 'text' };
import installer from '../../assets/skills/skill-installer/SKILL.md' with { type: 'text' };
import { builtinComputerUseSkillId, createBuiltinComputerUseSkillSource } from './builtin';
import { createBuiltinMarkdownSkill } from './builtin-markdown';
import { createPackagedOfficeSkillSources } from './office-source';
/** Packaged immutable knowledge. This registry grants no runtime or filesystem authority. */
export function createBuiltinSkillSources() {
  return [
    { id: builtinComputerUseSkillId, source: createBuiltinComputerUseSkillSource() },
    createBuiltinMarkdownSkill(
      'skill-creator',
      'Create, revise, or evaluate a reusable agent skill from a workflow, examples, or feedback.',
      creator,
    ),
    createBuiltinMarkdownSkill(
      'skill-installer',
      'Find relevant skills in the official Codex and Claude Code GitHub repositories or on skills.sh, and guide the user through adding a selected skill to Kite.',
      installer,
    ),
    ...createPackagedOfficeSkillSources(),
  ];
}
