import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import otherDesktop from '../../assets/skills/computer-use/other.md' with { type: 'text' };
import macDesktop from '../../assets/skills/computer-use/SKILL.md' with { type: 'text' };
import windowsDesktop from '../../assets/skills/computer-use/windows.md' with { type: 'text' };
import desktopWorkflow from '../../assets/skills/computer-use/workflow.md' with { type: 'text' };
import creator from '../../assets/skills/skill-creator/SKILL.md' with { type: 'text' };
import installer from '../../assets/skills/skill-installer/SKILL.md' with { type: 'text' };
import { builtinBrowserUseSkillId, createBuiltinBrowserUseSkillSource } from './builtin';
import { createBuiltinMarkdownSkill } from './builtin-markdown';
import { installerFiles } from './installer-files';
import { bundledOfficeSkillDirectory, createPackagedOfficeSkillSources } from './office-source';

// Host launcher arguments are supplied at load time, never persisted in a skill release.
export { installer as installerSkillMarkdown };
export type InstallerResource = { launcher: string; runtime: string; configuration?: string };

function installerDocument(resource?: InstallerResource) {
  const heading = '\n\n## Bundled installer resource\n\n';
  if (!resource)
    return installer + heading + 'Unavailable on this host. Do not attempt a shell installation.';
  const args = [resource.launcher, resource.runtime];
  if (resource.configuration) args.push('--user-config', resource.configuration);
  if (args.some((arg) => /[\r\n\0]/.test(arg))) throw Error('invalid_installer_path');
  const literal = (value: string, ps: boolean) =>
    "'" +
    (ps ? value.replace(/['‘’‚‛]/gu, (char) => char + char) : value.replaceAll("'", "'\\''")) +
    "'";
  const command = (ps: boolean) => args.map((arg) => literal(arg, ps)).join(' ');
  return (
    installer +
    heading +
    'Git Bash / POSIX:\n' +
    command(false) +
    '\n\nPowerShell:\n& ' +
    command(true)
  );
}

/** Only the selected platform and shared workflow enter the skill version and body. */
export function desktopSkill(platform: NodeJS.Platform) {
  const instructions =
    platform === 'win32' ? windowsDesktop : platform === 'darwin' ? macDesktop : otherDesktop;
  return createBuiltinMarkdownSkill(
    'computer-use',
    'Inspect and operate authorized local desktop applications and native dialogs through accessibility controls.',
    [instructions.trimEnd(), desktopWorkflow].join('\n\n'),
    [platform === 'win32' ? 'computer.execute' : 'shell.execute'],
    'computer-use',
  );
}

/** Packaged immutable knowledge. This registry grants no runtime or filesystem authority. */
export function createBuiltinSkillSources(resource?: InstallerResource) {
  return [
    { id: builtinBrowserUseSkillId, source: createBuiltinBrowserUseSkillSource() },
    createBuiltinMarkdownSkill(
      'skill-creator',
      'Author a new skill or edit and evaluate its instructions from examples, workflows or feedback. Use skill-installer for installing or updating from an existing source.',
      creator,
    ),
    createBuiltinMarkdownSkill(
      'skill-installer',
      'Explain what skills can do, explore practical use cases, find, compare and recommend skills for a task or project. Install, update, repair or verify Kite skills from local folders, archives, repositories or marketplaces. Use for source-based upgrades and conflicts. Write only on explicit request.',
      installerDocument(resource),
    ),
    desktopSkill(process.platform),
    ...createPackagedOfficeSkillSources(),
  ];
}

export async function installerSkillScripts() {
  const office = bundledOfficeSkillDirectory();
  if (!office) throw Error('skill_unavailable');
  const directory = join(office, '..', 'skill-installer', 'scripts');
  const files = new Map<string, string>();
  for (const file of installerFiles) {
    const path = join(directory, file);
    if (!(await lstat(path)).isFile()) throw Error('skill_resource_denied');
    files.set(`scripts/${file}`, await readFile(path, 'utf8'));
  }
  return files;
}
