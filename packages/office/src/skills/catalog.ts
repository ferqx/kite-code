import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import upstream from '../../assets/manifest.json';
import { hash, matchesAsset } from './integrity';

type OfficeSkill = keyof typeof upstream.skills;
export class OfficeAssetError extends Error {
  readonly code: 'skill_unavailable' | 'skill_version_changed' | 'skill_resource_not_declared';
  constructor(code: OfficeAssetError['code']) {
    super(code);
    this.code = code;
  }
}

/** The exact source and built asset layouts. A workspace path cannot supply a builtin. */
export function bundledOfficeSkillDirectory(): string | undefined {
  const roots =
    import.meta.file === 'catalog.ts'
      ? [join(import.meta.dirname, '..', '..', 'assets', 'skills')]
      : [join(import.meta.dirname, 'office'), join(import.meta.dirname, 'skills', 'office')];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const stat = lstatSync(root);
    if (stat.isDirectory() && !stat.isSymbolicLink()) return realpathSync(root);
  }
  return undefined;
}

export async function officeSkillNotices() {
  const root = bundledOfficeSkillDirectory();
  if (!root) throw new OfficeAssetError('skill_unavailable');
  const notices = new Map<string, string>();
  for (const file of upstream.sharedFiles) {
    const bytes = await readFile(join(root, file.path));
    if (!matchesAsset(bytes, file)) throw new OfficeAssetError('skill_version_changed');
    notices.set(file.path, bytes.toString('utf8'));
  }
  return notices;
}

function officeSkill(key: OfficeSkill) {
  const { name, directory, description, files } = upstream.skills[key];
  const textFiles = files.filter((file) => !('binary' in file && file.binary));
  const byPath = new Map(textFiles.map((file) => [file.path, file]));
  const appendix =
    key === 'pdf'
      ? `\n\n## Kite runtime\n\nThe bundled copies of this skill and its support files are read-only. Resolve this skill's relative paths from the \`${directory}\` directory under \`KITE_OFFICE_SKILLS_DIR\`. In PowerShell this is \`$env:KITE_OFFICE_SKILLS_DIR\`. Use the Shell and file operations already authorized for your run. Work from the attached source copy. Save the verified final PDF in the workspace or at the user's requested location. Use dependencies available to that Shell.\n`
      : '';
  const revision = key === 'pdf' ? upstream.pdfRevision : upstream.officeCliRevision;
  const version = hash(JSON.stringify([revision, key, files, appendix]));

  async function read(path: string) {
    const file = byPath.get(path);
    if (!file) throw new OfficeAssetError('skill_resource_not_declared');
    const root = bundledOfficeSkillDirectory();
    if (!root) throw new OfficeAssetError('skill_unavailable');
    const bytes = await readFile(join(root, directory, file.path)).catch(() => {
      throw new OfficeAssetError('skill_unavailable');
    });
    if (!matchesAsset(bytes, file)) throw new OfficeAssetError('skill_version_changed');
    return bytes.toString('utf8');
  }

  const resources = textFiles
    .filter((file) => file.path !== 'SKILL.md')
    .map(({ path, sha256 }) => ({
      path,
      version: sha256,
    }));
  return {
    key,
    version,
    name,
    description,
    resources,
    readDocument: async () => (await read('SKILL.md')) + appendix,
    readResource: async (path: string) => {
      if (path === 'SKILL.md') throw new OfficeAssetError('skill_resource_not_declared');
      return read(path);
    },
  };
}

export function listOfficeSkills() {
  return (Object.keys(upstream.skills) as OfficeSkill[]).map(officeSkill);
}
