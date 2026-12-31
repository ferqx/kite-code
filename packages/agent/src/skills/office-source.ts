import {
  listOfficeSkills,
  officeSkillNotices as notices,
  OfficeAssetError,
} from '@kite-ai/office/skills';
import { createBuiltinSkillSource } from './builtin-source';
import { SkillError } from './skill-error';

export { bundledOfficeSkillDirectory } from '@kite-ai/office/skills';

function skillError(error: unknown): never {
  if (error instanceof OfficeAssetError) throw new SkillError(error.code);
  throw error;
}

export function officeSkillNotices() {
  return notices().catch(skillError);
}

export function createPackagedOfficeSkillSources() {
  return listOfficeSkills().map((skill) =>
    createBuiltinSkillSource({
      id: `office.${skill.key}`,
      name: skill.name,
      description: skill.description,
      version: skill.version,
      readDocument: () => skill.readDocument().catch(skillError),
      resources: skill.resources.map(({ path, version }) => ({
        path,
        version,
        read: () => skill.readResource(path).catch(skillError),
      })),
    }),
  );
}
