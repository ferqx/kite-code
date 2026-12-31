import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import officeSkills from '../assets/manifest.json';
import { matchesAsset } from '../src/skills/integrity';

const skillsSource = resolve(import.meta.dir, '../assets/skills');

function readAsset(file: { path: string; bytes: number; sha256: string }) {
  if (!file.path.split('/').every((part) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part)))
    throw Error('invalid_office_skill_path');
  const bytes = readFileSync(resolve(skillsSource, file.path));
  if (!matchesAsset(bytes, file)) throw Error(`office_skill_asset_mismatch:${file.path}`);
  return bytes;
}

export function officeLicense() {
  return readAsset(officeSkills.sharedFiles.find((file) => file.path === 'LICENSE')!);
}

export function copyOfficeSkillAssets(destination: string) {
  const skillsDestination = resolve(destination, 'office');
  const skillFiles = [
    ...officeSkills.sharedFiles,
    ...Object.values(officeSkills.skills).flatMap(({ directory, files }) =>
      files.map((file) => ({ ...file, path: `${directory}/${file.path}` })),
    ),
  ];
  for (const file of skillFiles) {
    const bytes = readAsset(file);
    const output = resolve(skillsDestination, file.path);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, bytes);
  }
}
