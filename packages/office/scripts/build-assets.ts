import { resolve } from 'node:path';
import { copyOfficeSkillAssets } from './copy-skill-assets';

export { copyOfficeSkillAssets, officeLicense } from './copy-skill-assets';
export { readOfficeCliRelease } from './prepare-officecli';

if (import.meta.main) copyOfficeSkillAssets(resolve(process.argv[2] ?? 'dist', 'skills'));
