/// <reference path="./python.d.ts" />
import desktopControls from '../../assets/skills/computer-use/controls.md' with { type: 'text' };
import otherDesktop from '../../assets/skills/computer-use/other.md' with { type: 'text' };
import macDesktop from '../../assets/skills/computer-use/SKILL.md' with { type: 'text' };
import windowsDesktop from '../../assets/skills/computer-use/windows.md' with { type: 'text' };
import desktopWorkflow from '../../assets/skills/computer-use/workflow.md' with { type: 'text' };
import creator from '../../assets/skills/skill-creator/SKILL.md' with { type: 'text' };
import installer from '../../assets/skills/skill-installer/SKILL.md' with { type: 'text' };
import installFiles from '../../assets/skills/skill-installer/scripts/install.py' with {
  type: 'text',
};
import { builtinBrowserUseSkillId, createBuiltinBrowserUseSkillSource } from './builtin';
import { createBuiltinMarkdownSkill } from './builtin-markdown';
import { createPackagedOfficeSkillSources } from './office-source';

/** Only the selected platform and shared workflow enter the skill version and body. */
export function desktopSkill(platform: NodeJS.Platform) {
  const instructions =
    platform === 'win32' ? windowsDesktop : platform === 'darwin' ? macDesktop : otherDesktop;
  return createBuiltinMarkdownSkill(
    'computer-use',
    'Inspect and operate authorized local desktop applications and native dialogs through accessibility controls.',
    [
      instructions.trimEnd(),
      ...(platform === 'win32' || platform === 'darwin' ? [desktopControls.trimEnd()] : []),
      desktopWorkflow,
    ].join('\n\n'),
    [platform === 'win32' ? 'computer.execute' : 'shell.execute'],
    'computer-use',
  );
}

/** Packaged immutable knowledge. This registry grants no runtime or filesystem authority. */
export function createBuiltinSkillSources() {
  return [
    { id: builtinBrowserUseSkillId, source: createBuiltinBrowserUseSkillSource() },
    createBuiltinMarkdownSkill(
      'skill-creator',
      'Author a new skill or edit and evaluate its instructions from examples, workflows or feedback. Use skill-installer for installing or updating from an existing source.',
      creator,
    ),
    createBuiltinMarkdownSkill(
      'skill-installer',
      'Explain, list, compare and recommend skills. Install, update, repair or verify individual Kite skills, collections, selected subsets and portable skills from plugins. Accept GitHub, skills.sh, names, install commands, documentation, local files and marketplaces. Use for source-based upgrades and conflicts. Write only on explicit request.',
      installer,
      [],
      'kite.skill-installer',
      { 'scripts/install.py': installFiles },
    ),
    desktopSkill(process.platform),
    ...createPackagedOfficeSkillSources(),
  ];
}
