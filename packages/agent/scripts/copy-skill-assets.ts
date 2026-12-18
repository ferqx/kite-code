import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type officeManifest from '../assets/skills/office-manifest.json';
import { installerFiles } from '../src/skills/installer-files';

export function copySkillAssets(assets: string, destination: string) {
  const scripts = resolve(destination, 'skill-installer/scripts');
  mkdirSync(scripts, { recursive: true });
  for (const file of installerFiles) {
    writeFileSync(
      resolve(scripts, file),
      readFileSync(resolve(assets, 'skill-installer/scripts', file)),
    );
  }
  const skillsDestination = resolve(destination, 'office');
  const skillsSource = resolve(assets, 'office');
  const officeSkills: typeof officeManifest = JSON.parse(
    readFileSync(resolve(assets, 'office-manifest.json'), 'utf8'),
  );
  const skillFiles = [
    ...officeSkills.sharedFiles,
    ...Object.values(officeSkills.skills).flatMap(({ directory, files }) =>
      files.map((file) => ({ ...file, path: `${directory}/${file.path}` })),
    ),
  ];
  for (const file of skillFiles) {
    if (!file.path.split('/').every((part) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part)))
      throw Error('invalid_office_skill_path');
    const bytes = readFileSync(resolve(skillsSource, file.path));
    if (
      bytes.length !== file.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== file.sha256
    )
      throw Error(`office_skill_asset_mismatch:${file.path}`);
    const output = resolve(skillsDestination, file.path);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, bytes);
  }
}
