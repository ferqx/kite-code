export const installedSkillIdPrefix = 'user-skill.';

export type SkillMarketplaceUninstallSelection = {
  skillId: string;
  skillVersion: string;
};

export type SkillMarketplaceUninstallResult = {
  status: 'uninstalled' | 'already-uninstalled';
  skillId: string;
};

export type NativeSkillMarketplaceRequest = (
  | { method: 'settings.skills.uninstall' }
  | { method: 'settings.skills.openFile' }
  | { method: 'settings.skills.reveal' }
) & {
  generation: number;
  selection: SkillMarketplaceUninstallSelection;
};

export type NativeSkillMarketplaceResult = {
  kind: 'settings.skills.uninstall';
  result: SkillMarketplaceUninstallResult;
};

function validSkillSlug(value: string) {
  return (
    /^[a-z\d](?:[a-z\d-]{0,62}[a-z\d])?$/.test(value) &&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|browser-use|computer-use)$/.test(value)
  );
}

export function isSkillMarketplaceUninstallSelection(
  value: unknown,
): value is SkillMarketplaceUninstallSelection {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const { skillId, skillVersion } = value as Partial<SkillMarketplaceUninstallSelection>;
  return (
    Object.keys(value).length === 2 &&
    typeof skillId === 'string' &&
    skillId.startsWith(installedSkillIdPrefix) &&
    validSkillSlug(skillId.slice(installedSkillIdPrefix.length)) &&
    typeof skillVersion === 'string' &&
    /^[0-9a-f]{64}$/.test(skillVersion)
  );
}
